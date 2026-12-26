// board/tools/shots.mjs: real-pixel pictures of the board at set window widths, from a HEADLESS Brave (or Chrome) with
// its own throwaway profile (never his), driven over the DevTools protocol with Node's own WebSocket (no puppeteer).
// Point it at a THROWAWAY bridge (node board/tools/dev.mjs <port>); it refuses 8787.
//   node board/tools/shots.mjs <port> <out dir> [widths=390,640,...] [states=default,chat-hidden,two-hidden,chat-wide]
//   node board/tools/shots.mjs <port> --csp      (proves a CSSOM style.setProperty passes the board's CSP)
//   node board/tools/shots.mjs <port> --stack <out dir>  (narrow windows: the automatic arrangement; exit 1 on a failure)
//   node board/tools/shots.mjs <port> --narrow <out dir>  (narrow lanes on a touch screen and a phone: row titles keep their width; exit 1 on a failure)
//   node board/tools/shots.mjs <port> --composer <out dir>  (the chat box beside the app's Speak in a narrow lane; exit 1 on a failure)
//   node board/tools/shots.mjs <port> --focus <out dir>  (a phone 320-440 px with the message box focused: 16 px text, no sideways scroll with a long unbroken word in the box and in a note, Return a new line; exit 1 on a failure)
//   node board/tools/shots.mjs <port> --diff <out dir>  (story #322: Changes on a Work row and an MRs row at 390 touch and 1194, Default and Huge: the list, a wrapped diff, two comments; exit 1 on a failure)
//   node board/tools/shots.mjs <port> --touch <out dir>  (to-dos #980/#985: every lane at 390 px touch and 1194 px, Default and Huge: no control under 44 px under a finger, row buttons drawn small and on one line, no lane tab cut off, no lane title shortened, a note's Reply inside its lane with a mouse; exit 1 on a failure)
//   node board/tools/shots.mjs <port> --todos <out dir>  (to-do #1272: To-do rows seeded by seed.mjs seedLongTodos at 390 touch, 1194 and a very wide lane, Default and Huge: a closed row at most 2 lines, its meta one line with "+N" counting what is hidden, a click opens and closes it (aria-expanded), the row as wide as its lane; exit 1 on a failure)
//   node board/tools/shots.mjs <port> --autofix <out dir>  (story #327: the MRs chips, Filters > Auto-fix and the give-up row at 390 and 820; exit 1 on a failure)
//   node board/tools/shots.mjs <port> --reply <out dir>  (to-dos #2138/#2139/#2063/#2143: the To do lane's Filters button at 390 and 440, and by the lane's own width at 1032, 1376 and 1280 with one to four lanes; an opened question's answers 44 px under a finger; and each row's Reply covering no control, touch and mouse)
//   node board/tools/shots.mjs <port> --rows <out dir>  (to-do #1003: Work rows at 390 touch and 1194, Default and Huge: no line of buttons alone, buttons in the right column, a running row at most 3 lines; exit 1 on a failure)
//   node board/tools/shots.mjs <port> --tickets <out dir>  (story #282, msg #1482: the Work column's ticket cards at 390 touch and 1280, Default and Huge, with a 200-character title forced on every card: To-do/Story name, the title on ONE line with an ellipsis (full title in title and aria-label) and Open on one row; exit 1 on a failure)
//   node board/tools/shots.mjs <port> --keys    (story #1798: Enter on the gear and on a row's Details presses them; exit 1 on a failure)
//   node board/tools/shots.mjs <port> --tabs    (to-dos #1007/#1011: Hide this tab on Jira, Settings' Hidden tabs and Show, the last tab kept; Check now on Work check ends with its result; exit 1 on a failure)
//   node board/tools/shots.mjs <port> --history <out dir> [marker]  (story #213: Chat at 390 touch and 1194, Default and Huge: Show older pages back to the first row with
//                                         the marker in its words (the bridge's archive too), each once; with the bridge cut off the device's own history draws and pages; Settings > General's line; exit 1 on a failure)
//   node board/tools/shots.mjs <port> --transcript <out dir>  (story #152: Settings > General > Save transcript at 390 touch and 1194, Default and Huge: a new device saves
//                                         the whole conversation, a second save only the note added since, a third says nothing is new; the button 44 px under a finger; exit 1 on a failure)
//   node board/tools/shots.mjs <port> --scroll <out dir>  (to-do #1257: the chat at 390 touch with notes arriving: no touch listener a scroll waits on, no redraw on the touch that starts a drag on a note, every drag moves the list; to-do #1290: with a question card up the log keeps its room and a drag on the card moves it, the New messages pill covers not the box (to-do #2291: it floats over the log), a small pull from the end stays put, the reactions bar stays open after the lift; to-do #1338: the 1 s redraw under 16 ms at 340 and 520 notes, a long press with 520 in the normal press time, at Huge the newest note above the card and the log kept at its end; exit 1 on a failure)
//   node board/tools/shots.mjs <port> --phone-cards <out dir>  (to-do #2005: Chat at 390 touch: the Claude-asks card folded under 160 px with his newest message and tick in view after Send, an "Answered:" line, empty Send says why, Claude's state once in the header, a question note's reply quote, an option tapped offline queued and sent once; exit 1 on a failure)
//   node board/tools/shots.mjs <page port> --phone-cards <out dir> --relay <mac port>  (to-do #2010: the same over the relay, with relay-dev.mjs: the browser pairs first; plus the wordmark whole, 44 px stars, no Notify chip under the box, a tap on the connection chip says what it means, typing hides the Project row and All / Starred, three messages while Claude is off leave one note, the Answered line after a reload, "Replying to Claude:", the Notify switch in Settings)
//   node board/tools/shots.mjs <page port> --phone-nits <out dir> [--relay <mac port>]  (to-dos #1957, #2015: Work at 390 touch: Stop, Resume and Reply 44 px and inside the card, the opener 44 px, Show chips on with a mark and a fill; the header notices close on a tap outside; the away note's #n goes to his message; tapbacks named in words; no sticky hover; a long paste shows the caret; blocked notifications say why; exit 1 on a failure)
//   node board/tools/shots.mjs <page port> --phone-left <out dir> [--relay <mac port>]  (to-do #2017: Chat and Work at 390 touch: no "question for you" line while Chat is on screen, All / Starred off the edge, agent rows' buttons ending at the right alike, Details naming the change with the tab's word, Ask Claude reaching the bridge through the relay; exit 1 on a failure)
//   node board/tools/shots.mjs <page port> --pacing <out dir> --relay <mac port> [--before]  (to-do #2489: the usage popover's Pacing on a phone paired through the relay: Auto, Manual, a stepper and Pin each reach the Mac, 44 px controls inside 390 px; --before: the picture only; exit 1 on a failure)
//   node board/tools/shots.mjs <port> --keyboard <out dir>  (to-do #2244: typing on a phone with the keyboard up at 320, 390 and 440 touch: the header, lane bar, All / Starred and Hands-free step aside, Send keeps the box, a long message scrolls inside, the keyboard down lets the box go, one tap types again; an iPad and a desktop unchanged; exit 1 on a failure)
//   node board/tools/shots.mjs <port> --tidy <out dir> [--baseline <tidy-wide.json>]  (to-do #2251: Chat on a phone with the keyboard down at 320, 390 and 440 touch, each text size, the longest top bar, the app's Speak and Hands-free: the top bar one row, Project and All / Starred one row, Hands-free in the composer's row, the messages most of the screen; an iPad and a desktop measured, and with --baseline unchanged; exit 1 on a failure)
//   node board/tools/shots.mjs <port> --worktab <out dir> [--baseline <worktab-wide.json>]  (to-do #2277: Work at 320 and 390 touch, default and huge text, 1 and 3 workers running: the first worker card in the top third at 320, every header, lane bar and Work bar control 44 px; an iPad and a desktop measured, and with --baseline unchanged; exit 1 on a failure)
//   node board/tools/shots.mjs <port> --topbar <out dir>  (to-dos #2488/#2477: at 390 and 320 touch, the top bar's controls at the same x and y on every tab, on one row, the percent with the right-hand group; the Work card's chevron to "#n" at most 16 px at 390 touch, 1194 touch and 1280 mouse, "#n" a 44 px target under a finger; exit 1 on a failure)
//   node board/tools/shots.mjs <port> --workbar <out dir>  (to-do #2463: Work's title row at a 450 px and a 760 px lane with a mouse and at 320 and 390 touch: Now | Finished and Filter on ONE line, nothing past the lane's edge; the Filter menu's four kinds, a kind turned off shows a count of 1 on the button and stays off after a reload, a tap outside and Escape close the menu; exit 1 on a failure)
//   node board/tools/shots.mjs <port> --uploads <out dir> [--relay <mac port>]  (to-do #2270: two photos at 390 and 320 touch on slow 3G: each tile's percent goes up, square tiles, 44 px take-off, a message sent meanwhile goes once both are up; a dropped upload waits, says why and when (44 px Try now) and goes up by itself; a refused one says why with 44 px Try again and Take it off; exit 1 on a failure)
//   node board/tools/shots.mjs <port> --capture <out dir>  (story #512: the camera button with a stand-in for the app: 44 px under a finger and at the row's end at 320, 390, 820, 1194, 1280 and 1366, Default and Huge, no new row, every tab still reached; the sheet with Send on screen; Cancel uploads nothing; a failed upload, Try now, a reload half way, a refusal; one message each, the message box and tray untouched; the line in one place from Sending to failed, off every button and link, also at Huge; exit 1 on a failure)
//   node board/tools/shots.mjs <port> --capture-draw <out dir> [rest]  (rest: without the panels; story #512: the page draws itself, nobody asked: every panel, scrolled, and the sheets at 390, 320 Huge, 820 Huge and 1280, each under 2% of its pixels apart from the real screenshot; a pairing code and a typed secret covered; what is missing said; sent from a phone's browser; exit 1 on a failure)
//   node board/tools/shots.mjs <port> --capture-web <out dir>  (story #512, phases 4 and 5: the browser's own picture, asked for from the sheet: the browser captures its own tab: one frame, stopped at once, as big as the screen, under 2% of its pixels apart from the real screenshot; no; another window; no capture at all; a chosen picture; the open row; the button on each sheet and the problem page at 390, 820, 1366 and 1280, and each one's line; exit 1 on a failure)
//   node board/tools/shots.mjs <port> --swipe <out dir>  (to-do #3253: a note with four pictures of different shapes, full screen, at 390x844, 834x1194 and 1194x834 with real touches and 1280 with a mouse: there and back, a short pull springs back, a flick, the ends, slanted, zoomed and its edge, swipe down and Close, the side buttons and arrow keys, reduced motion, the message box's pictures, one picture alone as before; the chat behind never moves; exit 1 on a failure)
//   node board/tools/shots.mjs <port> --check  (the lanes on the real page: routes, the lanes' graph mode, a narrow window; exit 1 on a failure)
// Each state is a board.lanes value put in the throwaway profile's localStorage before the load. Prints, per picture,
// the lanes on screen with their measured left edges and widths, so a sweep can be checked without opening every file.
import {spawn, spawnSync} from "node:child_process";
import {seedTicketTitle} from "./seed.mjs";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const BROWSERS = ["/Applications/Brave Browser.app/Contents/MacOS/Brave Browser", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"];
export const STATES = {
  "default": {v: 1, order: ["chat", "agents", "todos", "mrs"], hidden: [], widths: {}, last: null},
  "chat-hidden": {v: 1, order: ["chat", "agents", "todos", "mrs"], hidden: ["chat"], widths: {}, last: null},
  "two-hidden": {v: 1, order: ["chat", "agents", "todos", "mrs"], hidden: ["agents", "mrs"], widths: {}, last: null},
  "chat-wide": {v: 1, order: ["chat", "agents", "todos", "mrs"], hidden: [], widths: {chat: 675}, last: null},
  "moved": {v: 1, order: ["agents", "chat", "todos", "mrs"], hidden: [], widths: {}, last: null},
  "graphs": {v: 1, order: ["chat", "agents", "todos", "mrs"], hidden: [], widths: {}, last: null, graph: ["todos", "mrs"]}, // #2026: To do and MRs as graphs
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"];
const WIDTHS = [390, 640, 834, 940, 1024, 1194, 1240, 1366, 1500, 1920];

export async function launch(browsers = BROWSERS, waitMs = 10000, flags = []) {
  const bin = browsers.find(b => fs.existsSync(b));
  if (!bin) throw new Error("no Brave or Chrome in /Applications");
  let dir = "", child = null;
  const wipe = () => { try { if (dir) fs.rmSync(dir, {recursive: true, force: true, maxRetries: 5, retryDelay: 100}); } catch {} };
  // however this process ends (an error, Ctrl-C, a kill, a caller's timeout), the browser and its profile go with it. Set
  // before either exists: a kill that came between the spawn and these handlers left both behind (Linux CI, to-do #2094)
  const atExit = () => { try { if (child) child.kill("SIGKILL"); } catch {} wipe(); };
  const onSignal = () => process.exit(1);
  const unhook = () => { process.removeListener("exit", atExit); for (const sig of SIGNALS) process.removeListener(sig, onSignal); };
  process.once("exit", atExit);
  for (const sig of SIGNALS) process.once(sig, onSignal);
  try {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "nr-shots-"));
    child = spawn(bin, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${dir}`, "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--mute-audio", "--hide-scrollbars", ...flags, "about:blank"], {stdio: "ignore"});
  } catch (e) { wipe(); unhook(); throw e; }
  let ws = null;
  // the throwaway profile goes with the browser (awaited: a caller that exits next leaves nothing behind)
  const close = async () => {
    try { if (ws) ws.close(); } catch {}
    if (child.exitCode === null && child.signalCode === null) {
      const gone = new Promise(r => child.once("exit", () => r(true)));
      child.kill();
      if (!await Promise.race([gone, sleep(3000).then(() => false)])) { child.kill("SIGKILL"); await Promise.race([gone, sleep(2000)]); }
    }
    wipe();
    unhook();
  };
  let send, evalJs; const events = [];
  try {
    const portFile = path.join(dir, "DevToolsActivePort");
    for (let i = 0; i < waitMs / 100 && !fs.existsSync(portFile); i++) await sleep(100);
    const [port] = fs.readFileSync(portFile, "utf8").split("\n");
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const page = list.find(t => t.type === "page");
    ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((ok, bad) => { ws.onopen = ok; ws.onerror = bad; });
    let id = 0; const waiting = new Map();
    ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id && waiting.has(d.id)) { const w = waiting.get(d.id); waiting.delete(d.id); d.error ? w.bad(new Error(JSON.stringify(d.error))) : w.ok(d.result); } else events.push(d); };
    send = (method, params = {}) => new Promise((ok, bad) => { const n = ++id; waiting.set(n, {ok, bad}); ws.send(JSON.stringify({id: n, method, params})); });
    evalJs = async expr => { const r = await send("Runtime.evaluate", {expression: expr, awaitPromise: true, returnByValue: true}); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails)); return r.result.value; };
    await send("Page.enable"); await send("Runtime.enable"); await send("Log.enable");
  } catch (e) { await close(); throw e; } // a browser that never came up is not left running
  return {send, evalJs, events, close, bin};
}

async function load(b, url, width, lanes) {
  await b.send("Emulation.setDeviceMetricsOverride", {width, height: 900, deviceScaleFactor: 1, mobile: false});
  await b.send("Page.navigate", {url});
  await sleep(600);
  await b.evalJs(`(() => { try { ${lanes ? `localStorage.setItem("board.lanes", ${JSON.stringify(JSON.stringify(lanes))});` : `localStorage.removeItem("board.lanes");`} } catch (e) {} })()`);
  await b.send("Page.reload", {ignoreCache: true});
  await sleep(2500); // a poll round (3 s cadence: the first at once) fills the panels
}

// what is on screen: each shown lane's left edge and width, measured
const MEASURE = `JSON.stringify([...document.querySelectorAll(".pane")].filter(p => getComputedStyle(p).display !== "none").map(p => { const r = p.getBoundingClientRect(); return [p.getAttribute("aria-label"), Math.round(r.left), Math.round(r.width)]; }).sort((a, b) => a[1] - b[1]))`;

async function shots(port, out, widths, states) {
  fs.mkdirSync(out, {recursive: true});
  const b = await launch();
  const url = `http://127.0.0.1:${port}/board/`;
  try {
    for (const w of widths) for (const s of states) {
      await load(b, url, w, STATES[s]);
      const shot = await b.send("Page.captureScreenshot", {format: "png"});
      const file = path.join(out, `board-${w}-${s}.png`);
      fs.writeFileSync(file, Buffer.from(shot.data, "base64"));
      console.log(`${w} ${s}: ${await b.evalJs(MEASURE)}  ${file}`);
    }
    await b.evalJs(`(() => { try { localStorage.removeItem("board.lanes"); } catch (e) {} })()`);
  } finally { await b.close(); }
}

// CSP proof: on the board's own page (its CSP header), a CSSOM write of a custom property lands and raises no
// violation; a style ATTRIBUTE written the same way is refused (the control: the CSP is really on).
async function csp(port) {
  const b = await launch();
  try {
    await b.send("Emulation.setDeviceMetricsOverride", {width: 1500, height: 900, deviceScaleFactor: 1, mobile: false});
    await b.send("Page.navigate", {url: `http://127.0.0.1:${port}/board/`});
    await sleep(1500);
    const r = await b.evalJs(`(async () => {
      const v = []; document.addEventListener("securitypolicyviolation", e => v.push(e.violatedDirective + " " + e.blockedURI));
      const el = document.querySelector(".panes") || document.body;
      el.style.setProperty("--w-probe", "123px");
      const cssom = getComputedStyle(el).getPropertyValue("--w-probe").trim();
      const t = document.createElement("div"); document.body.appendChild(t);
      t.setAttribute("style", "--w-attr: 77px");
      const attr = getComputedStyle(t).getPropertyValue("--w-attr").trim();
      t.remove(); el.style.removeProperty("--w-probe");
      await new Promise(r => setTimeout(r, 300));
      const lanes = getComputedStyle(document.querySelector(".panes")).getPropertyValue("--w-chat").trim();
      return {cssomValue: cssom, attrValue: attr, violations: v, boardVarChat: lanes};
    })()`);
    const ua = await b.evalJs("navigator.userAgent");
    console.log(JSON.stringify({browser: b.bin, ua, ...r}, null, 2));
  } finally { await b.close(); }
}

// The handlers no spago test reaches, on the real page (code review of #2008). Each line is ok or FAILED; exit 1 on any.
async function check(port) {
  const b = await launch();
  const url = `http://127.0.0.1:${port}/board/`;
  const wideChat = {v: 1, order: ["chat", "agents", "todos", "mrs"], hidden: [], widths: {chat: 675}, last: null};
  const open = async (width, hash, lanes) => {
    await b.send("Emulation.setDeviceMetricsOverride", {width, height: 900, deviceScaleFactor: 1, mobile: false});
    await b.send("Page.navigate", {url: "about:blank"});
    await b.send("Page.navigate", {url});
    await sleep(600);
    await b.evalJs(`(() => { localStorage.clear(); localStorage.setItem("board.chat", "1"); ${lanes ? `localStorage.setItem("board.lanes", ${JSON.stringify(JSON.stringify(lanes))});` : ""} })()`);
    await b.send("Page.navigate", {url: "about:blank"});
    await b.send("Page.navigate", {url: url + hash});
    await sleep(2500);
  };
  const on = async () => JSON.parse(await b.evalJs(MEASURE));
  const fits = `document.querySelector(".panes").scrollWidth <= innerWidth`;
  const key = async k => { await b.send("Input.dispatchKeyEvent", {type: "keyDown", key: k, text: k}); await b.send("Input.dispatchKeyEvent", {type: "keyUp", key: k}); await sleep(300); };
  let failed = 0;
  const say = (ok, what, got) => { if (!ok) failed++; console.log(`${ok ? "ok    " : "FAILED"} ${what}${ok ? "" : ": " + JSON.stringify(got)}`); };
  try {
    // 1. #2026: the old #/graph opens the To do lane in graph mode (four lanes stay; the hash says #/todos; saved)
    await open(1500, "#/graph", null);
    let v = await on();
    const saved = () => b.evalJs(`JSON.parse(localStorage.getItem("board.lanes") || "{}").graph || []`);
    say(v.length === 4 && await b.evalJs(`!!document.querySelector('[data-testid="board.lane.todos"] [data-testid="ai.todos.graph.view"], [data-testid="board.lane.todos"] [data-testid="ai.todos.graph.empty"]')`) && await b.evalJs(`location.hash`) === "#/todos" && (await saved()).join() === "todos", "#/graph: four lanes, To do drawn as its graph, the hash #/todos, saved", v);
    // 2. the MRs switch: the MR graph in the MRs lane, saved; List brings the rows back
    await b.evalJs(`document.querySelector('[data-testid="board.lane.mrs.graph"]').click()`); await sleep(400);
    say(await b.evalJs(`!!document.querySelector('[data-testid="board.lane.mrs"] [data-testid="ai.changes.graph.view"], [data-testid="board.lane.mrs"] [data-testid="ai.changes.graph.empty"]')`) && (await saved()).join() === "todos,mrs", "MRs' Graph switch: the MR graph, saved with To do's", await saved());
    await b.evalJs(`document.querySelector('[data-testid="board.lane.mrs.list"]').click()`); await sleep(400);
    say(await b.evalJs(`!!document.querySelector('[data-testid="ai.changes.panel"]')`) && (await saved()).join() === "todos", "MRs' List switch: the rows again", await saved());
    // 3. a reload keeps the modes; an old pref (no graph key) loads as lists
    await open(1500, "#/agents", {v: 1, order: ["chat", "agents", "todos", "mrs"], hidden: [], widths: {}, last: null, graph: ["mrs"]});
    say(await b.evalJs(`!!document.querySelector('[data-testid="board.lane.mrs"] .graph-wrap, [data-testid="board.lane.mrs"] [data-testid="ai.changes.graph.empty"]')`) && await b.evalJs(`!!document.querySelector('[data-testid="ai.todos.panel"], [data-testid="board.lane.todos"] .rows')`), "a saved MRs graph comes back; To do (not saved as a graph) is a list", null);
    await open(1500, "#/agents", wideChat);
    say(await b.evalJs(`!document.querySelector(".graph-wrap") && !document.querySelector('[data-testid="board.tab.graph"]')`), "an old pref: every lane a list, and no Graph chip", null);
    // 4. g on the row cursor's lane: j moves the cursor in Agents (first lane); with none on To do / MRs it is To do
    await key("g");
    say((await saved()).join() === "todos", "g with no cursor on To do / MRs: To do becomes a graph", await saved());
    await key("g");
    say((await saved()).join() === "", "g again: back to a list", await saved());
    // 5. room for one lane: the switch is still in the lane's head; m brings Chat
    await open(600, "#/graph", null);
    v = await on();
    say(v.length === 1 && v[0][0] === "To do" && await b.evalJs(`getComputedStyle(document.querySelector('[data-testid="board.lane.todos.list"]')).display !== "none"`), "600 wide, #/graph: To do alone in graph mode, its List switch on screen", v);
    await key("m");
    v = await on();
    say(v.length === 1 && v[0][0] === "Chat" && await b.evalJs(`document.activeElement && document.activeElement.id`) === "composer", "m there: Chat, the message box focused", v);
    await b.evalJs(`(() => { try { localStorage.clear(); } catch (e) {} })()`);
  } finally { await b.close(); }
  return failed;
}

// To-dos #1007 and #1011 on the real page: Jira hidden from its ⋯ (off the bar, saved on the bridge, listed in Settings
// with Show, back with Show); every tab but one hidden, the last one's Hide this tab disabled; Check now on Work check's
// own page: "Checking now" gives way to the result without the row being opened again. Waits on the page, never a timer.
async function tabsRun(port) {
  const b = await launch();
  const url = `http://127.0.0.1:${port}/board/`;
  let failed = 0;
  const say = (ok, what, got) => { if (!ok) failed++; console.log(`${ok ? "ok    " : "FAILED"} ${what}${ok ? "" : ": " + JSON.stringify(got)}`); };
  const until = async (expr, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await b.evalJs(expr)) return true; await sleep(200); } return false; };
  const q = id => `document.querySelector('[data-testid="${id}"]')`;
  const click = async id => { await until(`!!${q(id)} && !${q(id)}.disabled`); await b.evalJs(`${q(id)}.click()`); };
  // the tabs drawn on the lane bar, and every one hidden but `keep` through its own ⋯ (as he would)
  const tabs = () => b.evalJs(`[...document.querySelectorAll(".tabs .tab")].map(t => t.id.replace("lanetab-", ""))`);
  const slug = {changes: "mrs"};
  const hideVia = async lane => { await b.evalJs(`location.hash = "/${lane === "mrs" ? "changes" : lane}"`); await click(`board.lane.${lane}.menu`); await click(`board.lane.${lane}.hideTab`); await until(`!document.getElementById("lanetab-${lane === "mrs" ? "changes" : lane}")`); };
  try {
    await b.send("Emulation.setDeviceMetricsOverride", {width: 1500, height: 900, deviceScaleFactor: 1, mobile: false});
    await b.send("Page.navigate", {url});
    await until(`!!${q("board.tab.jira")}`);
    // 1. Hide this tab on Jira: its tab goes, and stays gone after a reload (saved on the bridge); Settings lists it
    await b.evalJs(`location.hash = "/jira"`);
    await click("board.lane.jira.menu");
    await click("board.lane.jira.hideTab");
    say(await until(`!${q("board.tab.jira")} && !(${q("board.lane.jira")}?.classList.contains("on"))`), "Hide this tab: Jira off the lane bar and off the screen", await tabs());
    say(await b.evalJs(`location.hash !== "#/jira"`), "the tab it held moved to a lane on screen", await b.evalJs("location.hash"));
    await b.evalJs(`localStorage.clear()`);
    await b.send("Page.reload", {ignoreCache: true});
    say(await until(`!!${q("board.tab.todos")}`) && !(await tabs()).includes("jira"), "after a reload with this browser's storage cleared: still hidden (saved on the bridge)", await tabs());
    await click("board.settingsBtn");
    await click("board.settingsTab.general");
    say(await until(`!!${q("board.hiddenTab.jira")}`), "Settings > General > Hidden tabs lists Jira", null);
    await click("board.showTab.jira");
    say(await until(`!!${q("board.tab.jira")} && !!${q("board.hiddenTabsNone")}`), "Show: Jira back on the bar, the list empty", await tabs());
    await click("board.settingsClose");
    // 2. the last tab stays: every other tab hidden through its ⋯, then To do's Hide this tab is disabled
    for (const t of (await tabs()).map(x => slug[x] || x).filter(x => x !== "todos")) await hideVia(t);
    say(JSON.stringify(await tabs()) === '["todos"]', "every other tab hidden: To do alone on the bar", await tabs());
    await click("board.lane.todos.menu");
    say(await until(`!!${q("board.lane.todos.hideTab")} && ${q("board.lane.todos.hideTab")}.disabled`), "the last tab's Hide this tab is shown disabled", null);
    await click("board.settingsBtn");
    await click("board.settingsTab.general");
    for (const t of ["chat", "agents", "mrs", "plan", "jira"]) if (await b.evalJs(`!!${q("board.showTab." + t)}`)) { await click("board.showTab." + t); await until(`!${q("board.showTab." + t)}`); }
    say(await until(`!!${q("board.hiddenTabsNone")}`), "Show on each: none hidden again", await tabs());
    await click("board.settingsClose");
    // 3. Check now on Work check's own page ends with its result, the row never reopened
    await click("board.settingsBtn");
    await click("board.settingsTab.watchers");
    await click("board.watcherRow.work");
    await click("board.watcherRun.work");
    const status = `(${q("board.watcherStatus.work")}?.textContent || "")`;
    // a pass quicker than the page's first read never shows "Checking now"; with BRIDGE_WATCHERS_TOOLS pointing at a slow
    // watch-work.mjs it does, and the result must still come without reopening the row
    console.log(`       (the page said "Checking now": ${await until(`${status}.includes("Checking now")`, 5000)})`);
    const ended = await until(`!${status}.includes("Checking now") && !!${q("board.watcherRun.work")} && !${q("board.watcherRunning.work")} && /Checked|Last check|nothing|failed/i.test(${status})`, 60000);
    say(ended, "Check now: the page shows the pass's result when it ends", await b.evalJs(status));
  } finally { await b.close(); }
  return failed;
}

// Story #1798: Enter on a focused button presses it. Real key events (Input.dispatchKeyEvent) on the gear and on a Work
// row's Details button; Enter in the chat composer still sends nothing new there and a text box keeps its own Enter.
//   node board/tools/shots.mjs <port> --keys
async function keysRun(port) {
  const b = await launch();
  const url = `http://127.0.0.1:${port}/board/`;
  let failed = 0;
  const say = (ok, what, got) => { if (!ok) failed++; console.log(`${ok ? "ok    " : "FAILED"} ${what}${ok ? "" : ": " + JSON.stringify(got)}`); };
  const until = async (expr, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await b.evalJs(expr)) return true; await sleep(200); } return false; };
  const enter = async () => { for (const type of ["keyDown", "keyUp"]) await b.send("Input.dispatchKeyEvent", {type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, ...(type === "keyDown" ? {text: "\r"} : {})}); await sleep(400); };
  try {
    await b.send("Emulation.setDeviceMetricsOverride", {width: 1500, height: 900, deviceScaleFactor: 1, mobile: false});
    await b.send("Page.navigate", {url});
    await until(`!!document.querySelector('[data-testid="board.settingsBtn"]')`);
    await sleep(2500);
    const gear = `document.querySelector('[data-testid="board.settingsBtn"]')`;
    await b.evalJs(`${gear}.focus()`);
    await enter();
    say(await b.evalJs(`${gear}.getAttribute("aria-expanded") === "true"`), "Enter on the gear opens Settings", null);
    await b.evalJs(`document.dispatchEvent(new KeyboardEvent("keydown", {key: "Escape", bubbles: true}))`); await sleep(400);
    await b.evalJs(`location.hash = "/agents"`); await sleep(800);
    const det = `document.querySelector(".row.agent .row-btn")`;
    say(await until(`!!${det}`), "a Work row with a Details button is on screen", null);
    const was = await b.evalJs(`${det}.getAttribute("aria-expanded")`);
    await b.evalJs(`${det}.focus()`);
    await enter();
    const now = await b.evalJs(`${det}.getAttribute("aria-expanded")`);
    say(now !== was, "Enter on a row's Details opens it", {was, now});
    await enter();
    say(await b.evalJs(`${det}.getAttribute("aria-expanded")`) === was, "Enter again closes it", null);
    // a text box keeps its own Enter: in the search box Enter does not open the cursor's row
    await b.evalJs(`document.dispatchEvent(new KeyboardEvent("keydown", {key: "c", bubbles: true}))`); await sleep(500);
    const comp = `document.getElementById("composer")`;
    if (await b.evalJs(`!!${comp}`)) {
      await b.evalJs(`${comp}.focus()`);
      await b.send("Input.insertText", {text: "hello"});
      const before = await b.evalJs(`${det}.getAttribute("aria-expanded")`);
      await enter();
      say(await b.evalJs(`${det}.getAttribute("aria-expanded")`) === before, "Enter in the chat composer opens no row", null);
    }
  } finally { await b.close(); }
  return failed;
}

// Narrow lanes (iPad, 2026-12-11): on a touch screen (Answer and Reply in the row, not floating) each lane at its
// narrowest and on a phone, every row title keeps at least 9em (or its whole line) while the chips wrap under it; a
// title squeezed to a letter a line fails. One picture per width (and per lane on the phone).
//   node board/tools/shots.mjs <port> --narrow <out dir>
export const NARROW_WIDTHS = [860, 960, 1194];
async function narrowRun(port, out) {
  fs.mkdirSync(out, {recursive: true});
  const b = await launch();
  const url = `http://127.0.0.1:${port}/board/`;
  let failed = 0, titles = 0;
  // per shown lane: its width, how many row titles, and the titles narrower than min(9em, their row's line)
  const MEASURE_TITLES = `JSON.stringify([...document.querySelectorAll(".pane")].filter(p => getComputedStyle(p).display !== "none" && p.getBoundingClientRect().width > 0).map(p => {
    const ts = [...p.querySelectorAll(".row-head .title")].filter(t => t.getBoundingClientRect().width > 0);
    const bad = ts.filter(t => { const em = parseFloat(getComputedStyle(t).fontSize); const line = t.parentElement.clientWidth; return t.getBoundingClientRect().width + 1 < Math.min(9 * em, line); }).map(t => [t.textContent.slice(0, 30), Math.round(t.getBoundingClientRect().width)]);
    return {lane: p.getAttribute("aria-label"), w: Math.round(p.getBoundingClientRect().width), titles: ts.length, bad};
  }))`;
  const cases = NARROW_WIDTHS.map(w => ({w, h: 900, mobile: false, tab: null})).concat(["To do", "Work", "MRs"].map(tab => ({w: 390, h: 844, mobile: true, tab})));
  try {
    for (const c of cases) {
      await b.send("Emulation.setDeviceMetricsOverride", {width: c.w, height: c.h, deviceScaleFactor: 1, mobile: c.mobile});
      await b.send("Emulation.setTouchEmulationEnabled", {enabled: true, maxTouchPoints: 5});
      await load(b, url, c.w, null);
      await b.send("Emulation.setDeviceMetricsOverride", {width: c.w, height: c.h, deviceScaleFactor: 1, mobile: c.mobile});
      if (c.tab) { await b.evalJs(`[...document.querySelectorAll(".tabs button")].find(x => x.textContent.trim().startsWith(${JSON.stringify(c.tab)})).click()`); await sleep(800); }
      const lanes = JSON.parse(await b.evalJs(MEASURE_TITLES));
      const r = await b.send("Page.captureScreenshot", {format: "png"});
      const f = path.join(out, `narrow-${c.w}${c.tab ? "-" + c.tab.replace(" ", "") : ""}.png`);
      fs.writeFileSync(f, Buffer.from(r.data, "base64"));
      for (const l of lanes) {
        titles += l.titles;
        if (l.titles === 0) { console.log(`skip   ${c.w}${c.tab ? " " + c.tab : ""} ${l.lane} (no rows)`); continue; }
        const ok = l.bad.length === 0;
        if (!ok) failed++;
        console.log(`${ok ? "ok    " : "FAILED"} ${c.w}${c.tab ? " " + c.tab : ""} ${l.lane} (${l.w} px, ${l.titles} titles)${ok ? "" : ": " + JSON.stringify(l.bad)}`);
      }
      console.log(`       picture ${f}`);
    }
  } finally { await b.close(); }
  if (titles === 0) { console.log("FAILED no row titles anywhere: nothing was checked"); failed++; }
  return failed;
}

// Story #327: auto-fix in the MRs panel at 390 (a phone, touch) and 820 (an iPad, To do and MRs side by side). Seed the
// bridge with auto-fix rows first (a repo switched on, a queued fix, a gave-up change). Per width: the MRs rows with their
// chips, the Filters section open, and To do > For you with the give-up row. Exit 1 when the Filters line, a switch or
// a chip is not on screen.
//   node board/tools/shots.mjs <port> --autofix <out dir>
async function autofixShots(port, out) {
  fs.mkdirSync(out, {recursive: true});
  const b = await launch();
  const url = `http://127.0.0.1:${port}/board/`;
  const lanes = {v: 1, order: ["chat", "agents", "todos", "mrs"], hidden: ["chat", "agents"], widths: {}, last: null};
  const has = sel => b.evalJs(`[...document.querySelectorAll(${JSON.stringify(sel)})].some(e => e.getBoundingClientRect().width > 0)`); // on screen, not only in the page
  const click = sel => b.evalJs(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (e) e.click(); return !!e; })()`);
  const tab = name => b.evalJs(`(() => { const t = [...document.querySelectorAll(".tabs button")].find(x => x.textContent.trim().startsWith(${JSON.stringify(name)})); if (t) t.click(); return !!t; })()`);
  const shoot = async name => { const r = await b.send("Page.captureScreenshot", {format: "png", captureBeyondViewport: false}); const f = path.join(out, name); fs.writeFileSync(f, Buffer.from(r.data, "base64")); console.log("       picture " + f); };
  let failed = 0;
  const check = async (what, sel) => { const ok = await has(sel); if (!ok) failed++; console.log(`${ok ? "ok    " : "FAILED"} ${what}`); };
  try {
    for (const c of [{w: 390, h: 844, mobile: true}, {w: 820, h: 1180, mobile: true}]) {
      await b.send("Emulation.setDeviceMetricsOverride", {width: c.w, height: c.h, deviceScaleFactor: 2, mobile: c.mobile});
      await b.send("Emulation.setTouchEmulationEnabled", {enabled: true, maxTouchPoints: 5});
      await load(b, url, c.w, c.w > 600 ? lanes : null);
      await b.send("Emulation.setDeviceMetricsOverride", {width: c.w, height: c.h, deviceScaleFactor: 2, mobile: c.mobile});
      if (c.w < 600) { if (!await tab("MRs")) await tab("PRs"); await sleep(800); } // the tab says the coordinator's word
      await check(`${c.w}: the Filters line`, '[data-testid="ai.changes.filters"]');
      await check(`${c.w}: a chip`, '[data-testid^="ai.changes.autofix.chip."]');
      await shoot(`autofix-${c.w}-rows.png`);
      await click('[data-testid="ai.changes.filters"]'); await sleep(500);
      await check(`${c.w}: a repo's switch`, '[data-testid^="ai.changes.autofix.toggle."]');
      await b.evalJs(`(() => { const e = document.querySelector('[data-testid="ai.changes.autofix"]'); if (e) e.scrollIntoView({block: "start"}); })()`); await sleep(300);
      await shoot(`autofix-${c.w}-filters.png`);
      if (c.w < 600) { await tab("To do"); await sleep(800); }
      await b.evalJs(`(() => { const e = [...document.querySelectorAll(".row")].find(r => /Auto-fix gave up/.test(r.textContent)); if (e) e.scrollIntoView({block: "center"}); })()`); await sleep(300);
      await shoot(`autofix-${c.w}-gaveup.png`);
    }
  } finally { await b.close(); }
  return failed;
}

// Auto stack (2026-12-11): too narrow for his saved layout, the board draws Chat and a stack of the rest instead,
// never writing his layout; wide again, his layout exactly. A drag on narrow edits that width's own arrangement.
//   node board/tools/shots.mjs <port> --stack <out dir>
async function stackRun(port, out) {
  fs.mkdirSync(out, {recursive: true});
  const b = await launch();
  const url = `http://127.0.0.1:${port}/board/`;
  let failed = 0;
  const say = (ok, what, got) => { if (!ok) failed++; console.log(`${ok ? "ok    " : "FAILED"} ${what}${ok ? "" : ": " + JSON.stringify(got)}`); };
  const size = async (width, height = 900) => { await b.send("Emulation.setDeviceMetricsOverride", {width, height, deviceScaleFactor: 1, mobile: false}); await sleep(500); };
  const rects = async () => JSON.parse(await b.evalJs(`JSON.stringify((() => { const m = document.querySelector(".panes").getBoundingClientRect(); const o = {}; for (const p of document.querySelectorAll(".pane")) { if (getComputedStyle(p).display === "none") continue; const r = p.getBoundingClientRect(); o[p.getAttribute("aria-label")] = {x: Math.round(r.left - m.left), y: Math.round(r.top - m.top), w: Math.round(r.width), h: Math.round(r.height)}; } o._board = {w: Math.round(m.width), h: Math.round(m.height)}; return o; })())`));
  const shot = async name => { const r = await b.send("Page.captureScreenshot", {format: "png"}); const f = path.join(out, name + ".png"); fs.writeFileSync(f, Buffer.from(r.data, "base64")); console.log(`       picture ${f}`); return f; };
  const box = async sel => JSON.parse(await b.evalJs(`JSON.stringify((() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return {x: r.left, y: r.top, w: r.width, h: r.height}; })())`));
  const mouse = (type, x, y, buttons = 1) => b.send("Input.dispatchMouseEvent", {type, x, y, button: "left", buttons, clickCount: type === "mouseMoved" ? 0 : 1});
  const drag = async (from, to) => {
    await mouse("mouseMoved", from.x, from.y, 0); await mouse("mousePressed", from.x, from.y);
    for (let i = 1; i <= 12; i++) { await mouse("mouseMoved", from.x + (to.x - from.x) * i / 12, from.y + (to.y - from.y) * i / 12); await sleep(16); }
    await sleep(150); await mouse("mouseReleased", to.x, to.y, 0); await sleep(400);
  };
  const title = async lane => { const r = await box(`[data-testid="board.lane.${lane}"] .pane-title`); return {x: r.x + 20, y: r.y + r.h / 2}; };
  const near = (a, c, d = 2) => Math.abs(a - c) <= d;
  // his saved layout: four columns, Chat a little wider (the default's shape); compared by its numbers, not its text
  const HIS = {v: 1, tree: {s: "row", kids: [{w: 0.3, t: "chat"}, {w: 0.24, t: "agents"}, {w: 0.23, t: "todos"}, {w: 0.23, t: "mrs"}]}, homes: {}};
  const sameNum = (x, y) => typeof x === "number" ? Math.abs(x - y) < 1e-9 : x && typeof x === "object" ? Object.keys(x).length === Object.keys(y || {}).length && Object.keys(x).every(k => sameNum(x[k], y[k])) : x === y;
  const savedRaw = () => b.evalJs(`localStorage.getItem("board.dock")`);
  const saved = async () => { const t = await savedRaw(); return t === null || sameNum(JSON.parse(t), HIS) ? "his" : t; };
  const log = (w, r) => console.log(`       ${w}: ` + Object.entries(r).map(([k, v]) => `${k} ${v.x},${v.y} ${v.w}x${v.h}`).join(" | "));
  const panes = r => Object.entries(r).filter(([k]) => k !== "_board").map(([, v]) => v);
  const noOverlap = r => { const ps = panes(r); return !ps.some((p, i) => ps.some((q, j) => i < j && p.x < q.x + q.w - 1 && q.x < p.x + p.w - 1 && p.y < q.y + q.h - 1 && q.y < p.y + p.h - 1)); };
  const minOk = r => Object.entries(r).filter(([k]) => k !== "_board").every(([k, v]) => v.w >= (k === "Chat" ? 319 : 279));
  try {
    await b.send("Page.addScriptToEvaluateOnNewDocument", {source: `window.__csp = []; document.addEventListener("securitypolicyviolation", e => window.__csp.push(e.violatedDirective + " " + e.blockedURI));`});
    await size(1500);
    await b.send("Page.navigate", {url}); await sleep(600);
    await b.evalJs(`(() => { localStorage.clear(); localStorage.setItem("board.chat", "1"); localStorage.setItem("board.lanes", ${JSON.stringify(JSON.stringify(STATES.default))}); localStorage.setItem("board.dock", ${JSON.stringify(JSON.stringify(HIS))}); })()`);
    await b.send("Page.reload", {ignoreCache: true}); await sleep(2500);
    const a = await rects(); log(1500, a); await shot("stack-1500-saved");
    const row4 = r => ["Chat", "Work", "To do", "MRs"].every(k => r[k] && r[k].y === 0 && r[k].h === r._board.h) && r.Chat.x === 0 && near(r.MRs.x + r.MRs.w, r._board.w);
    say(row4(a) && near(a.Chat.w, 450), "1500: his saved layout, four columns (Chat 30%)", a);
    const dock0 = await saved();
    await size(1366);
    const l = await rects(); log(1366, l); await shot("stack-1366");
    say(row4(l) && minOk(l), "1366 (iPad landscape): his four columns still fit, drawn as saved", l);
    await size(1024);
    const m = await rects(); log(1024, m); await shot("stack-1024");
    say(m.Chat.x === 0 && m.Chat.h === m._board.h && m.Work.h === m._board.h && near(m.Work.x, m.Chat.w, 1) && near(m["To do"].x, m.MRs.x) && m["To do"].y === 0 && near(m.MRs.y, m["To do"].h, 1) && noOverlap(m) && minOk(m), "1024: Chat, Work, then To do over MRs", m);
    await size(834);
    const n = await rects(); log(834, n); await shot("stack-834");
    say(n.Chat.x === 0 && n.Chat.h === n._board.h && ["Work", "To do", "MRs"].every(k => near(n[k].x, n.Chat.w, 1) && near(n[k].x + n[k].w, n._board.w)) && n.Work.y === 0 && near(n.MRs.y + n.MRs.h, n._board.h) && noOverlap(n) && minOk(n), "834 (iPad portrait): Chat its own column, Work / To do / MRs stacked right", n);
    say(await saved() === dock0, "834: board.dock not written by the arrangement", await saved());
    // a drag on narrow: MRs under Chat. That width's own arrangement; his saved layout untouched
    const ch = await box('[data-testid="board.lane.chat"]');
    await drag(await title("mrs"), {x: ch.x + ch.w / 2, y: ch.y + ch.h * 0.9});
    const o = await rects(); log("834 dragged", o); await shot("stack-834-dragged");
    say(near(o.MRs.x, 0) && near(o.MRs.y, o.Chat.h, 1) && near(o.Work.x, o.Chat.w, 1) && noOverlap(o), "834: MRs dragged under Chat", o);
    say(await saved() === dock0 && JSON.parse(await b.evalJs(`localStorage.getItem("board.dockAuto")`))["2"] !== undefined, "834: the drag saved as board.dockAuto[2], board.dock unchanged", await b.evalJs(`localStorage.getItem("board.dockAuto")`));
    await size(1024);
    const m2 = await rects();
    say(JSON.stringify(m2) === JSON.stringify(m), "1024: its own arrangement, untouched by the 834 drag", {m, m2});
    await size(1500);
    const a2 = await rects(); log("1500 again", a2); await shot("stack-1500-back");
    say(JSON.stringify(a2) === JSON.stringify(a) && await saved() === dock0, "1500 again: his saved layout exactly", {a, a2});
    await size(834); await b.send("Page.reload", {ignoreCache: true}); await sleep(2500);
    const o2 = await rects();
    say(JSON.stringify(o2) === JSON.stringify(o), "834 after a reload: his 834 arrangement kept", {o, o2});
    await b.evalJs(`document.querySelector('[data-testid="board.lane.chat.menu"]').click()`); await sleep(300);
    await shot("stack-834-menu");
    await b.evalJs(`document.querySelector('[data-testid="board.autoArrange"]').click()`); await sleep(400);
    const n2 = await rects();
    say(JSON.stringify(n2) === JSON.stringify(n), "834: ⋯ Auto arrange drops it: the automatic arrangement again", {n, n2});
    await size(650);
    const f = await rects(); await shot("stack-650");
    say(panes(f).length === 1, "650: one lane at a time, as before", f);
    const csp = await b.evalJs("window.__csp || []");
    say(csp.length === 0, "no CSP violation", csp);
    await b.evalJs(`(() => { try { localStorage.clear(); } catch (e) {} })()`);
  } finally { await b.close(); }
  return failed;
}

// The dock layout (docs/plans/2026-12-11-board-dock-layout.md) on the real page, with REAL pointer drags: the user's
// example (Chat left, Work upper right, To do below it, MRs closed, then reopened), Move to by keyboard, a divider,
// the chat box kept, 650 / 700 / 834 px, Reset layout, and no CSP violation. Pictures in <out>; exit 1 on a failure.
//   node board/tools/shots.mjs <port> --dock <out dir>
async function dockRun(port, out) {
  fs.mkdirSync(out, {recursive: true});
  const b = await launch();
  const url = `http://127.0.0.1:${port}/board/`;
  let failed = 0;
  const say = (ok, what, got) => { if (!ok) failed++; console.log(`${ok ? "ok    " : "FAILED"} ${what}${ok ? "" : ": " + JSON.stringify(got)}`); };
  const size = async (width, height = 900) => b.send("Emulation.setDeviceMetricsOverride", {width, height, deviceScaleFactor: 1, mobile: false});
  // every open pane's measured box, and the panes area's
  const rects = async () => JSON.parse(await b.evalJs(`JSON.stringify((() => { const m = document.querySelector(".panes").getBoundingClientRect(); const o = {}; for (const p of document.querySelectorAll(".pane")) { if (getComputedStyle(p).display === "none") continue; const r = p.getBoundingClientRect(); o[p.getAttribute("aria-label")] = {x: Math.round(r.left - m.left), y: Math.round(r.top - m.top), w: Math.round(r.width), h: Math.round(r.height)}; } o._board = {w: Math.round(m.width), h: Math.round(m.height)}; return o; })())`));
  const shot = async name => { const r = await b.send("Page.captureScreenshot", {format: "png"}); const f = path.join(out, name + ".png"); fs.writeFileSync(f, Buffer.from(r.data, "base64")); console.log(`       picture ${f}`); return f; };
  const box = async sel => JSON.parse(await b.evalJs(`JSON.stringify((() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return {x: r.left, y: r.top, w: r.width, h: r.height}; })())`));
  const mouse = (type, x, y, buttons = 1) => b.send("Input.dispatchMouseEvent", {type, x, y, button: "left", buttons, clickCount: type === "mouseMoved" ? 0 : 1});
  // a real drag: press, move in steps (a picture mid-way when asked), release
  const drag = async (from, to, midShot) => {
    await mouse("mouseMoved", from.x, from.y, 0); await mouse("mousePressed", from.x, from.y);
    for (let i = 1; i <= 12; i++) { await mouse("mouseMoved", from.x + (to.x - from.x) * i / 12, from.y + (to.y - from.y) * i / 12); await sleep(16); }
    await sleep(150);
    if (midShot) await shot(midShot);
    await mouse("mouseReleased", to.x, to.y, 0); await sleep(400);
  };
  const title = async lane => { const r = await box(`[data-testid="board.lane.${lane}"] .pane-title`); return {x: r.x + 20, y: r.y + r.h / 2}; };
  const key = async k => { await b.send("Input.dispatchKeyEvent", {type: "keyDown", key: k, code: k, windowsVirtualKeyCode: k === "Enter" ? 13 : 0, text: k === "Enter" ? "\r" : undefined}); await b.send("Input.dispatchKeyEvent", {type: "keyUp", key: k, code: k, windowsVirtualKeyCode: k === "Enter" ? 13 : 0}); await sleep(250); };
  const focusEnter = async id => { await b.evalJs(`document.querySelector('[data-testid="${id}"]').focus()`); await key("Enter"); };
  const fresh = async (width, lanes) => {
    await size(width);
    await b.send("Page.navigate", {url: "about:blank"});
    await b.send("Page.navigate", {url});
    await sleep(600);
    await b.evalJs(`(() => { localStorage.clear(); localStorage.setItem("board.chat", "1"); ${lanes ? `localStorage.setItem("board.lanes", ${JSON.stringify(JSON.stringify(lanes))});` : ""} })()`);
    await b.send("Page.reload", {ignoreCache: true}); await sleep(2500);
  };
  const reload = async () => { await b.send("Page.reload", {ignoreCache: true}); await sleep(2500); };
  const near = (a, c, d = 2) => Math.abs(a - c) <= d;
  try {
    // every CSP violation on every page load is kept on window.__csp
    await b.send("Page.addScriptToEvaluateOnNewDocument", {source: `window.__csp = []; document.addEventListener("securitypolicyviolation", e => window.__csp.push(e.violatedDirective + " " + e.blockedURI));`});
    let csp = [];
    const keepCsp = async () => { csp = csp.concat(await b.evalJs("window.__csp || []")); };
    // a. only an old board.lanes: the same four columns as the lanes drew (migration), saved as board.dock
    await fresh(1500, STATES.default);
    const a = await rects(); await shot("dock-a-migrated");
    console.log("       " + JSON.stringify(a));
    say(a.Chat && a.Chat.x === 0 && near(a.Chat.w, 400) && a.Work && a.Work.x === a.Chat.w && a["To do"] && a.MRs && near(a.MRs.x + a.MRs.w, 1500) && [a.Chat, a.Work, a["To do"], a.MRs].every(r => r.y === 0 && r.h === a._board.h), "a. migrated: Chat 400 px then Work, To do, MRs in one row, full height", a);
    await keepCsp();
    // b. Work's title dragged onto To do's top edge (a picture mid-drag: the drop highlight), then MRs' ×
    const td = await box('[data-testid="board.lane.todos"]');
    await drag(await title("agents"), {x: td.x + td.w / 2, y: td.y + td.h * 0.12}, "dock-b1-drag-highlight");
    say(await b.evalJs(`!document.querySelector(".drop-hint.on")`), "b. the highlight is gone after the drop", null);
    await b.evalJs(`document.querySelector('[data-testid="board.lane.mrs.hide"]').click()`); await sleep(400);
    const bb = await rects(); await shot("dock-b2-his-layout");
    console.log("       " + JSON.stringify(bb));
    say(bb.Chat.x === 0 && bb.Chat.y === 0 && bb.Chat.h === bb._board.h && !bb.MRs && near(bb.Work.x, bb["To do"].x) && bb.Work.y === 0 && near(bb["To do"].y, bb.Work.h, 1) && near(bb.Work.x + bb.Work.w, 1500) && near(bb["To do"].y + bb["To do"].h, bb._board.h) && bb.Work.x >= bb.Chat.w - 1, "b. Chat left full height, Work upper right, To do below it, MRs closed", bb);
    // c. the MRs chip: back where it was (right of the Work / To do stack, full height)
    await b.evalJs(`document.querySelector('[data-testid="board.tab.mrs"]').click()`); await sleep(400);
    const c = await rects(); await shot("dock-c1-mrs-reopened");
    console.log("       " + JSON.stringify(c));
    say(c.MRs && c.MRs.y === 0 && c.MRs.h === c._board.h && near(c.MRs.x, c.Work.x + c.Work.w) && near(c.MRs.x + c.MRs.w, 1500) && near(c.Work.x, c["To do"].x) && c.Work.y === 0, "c. MRs reopened right of the Work / To do stack, full height", c);
    // ... then put under To do with the ⋯ menu, by keyboard (Enter on the focused controls)
    await focusEnter("board.lane.mrs.menu");
    await focusEnter("board.lane.mrs.target.todos");
    await shot("dock-c2-move-menu");
    await focusEnter("board.lane.mrs.to.bottom");
    const c2 = await rects(); await shot("dock-c3-mrs-below-todo");
    console.log("       " + JSON.stringify(c2));
    say(near(c2.MRs.x, c2["To do"].x) && near(c2.MRs.y, c2["To do"].y + c2["To do"].h) && near(c2.MRs.y + c2.MRs.h, c2._board.h) && c2.Work.y === 0 && near(c2.Work.x, c2.MRs.x), "c. Move to → To do → Below by keyboard: MRs under To do, Work above", c2);
    say(await b.evalJs(`document.activeElement && document.activeElement.dataset.testid`) === "board.lane.mrs.menu", "c. focus back on MRs' ⋯ after the move", await b.evalJs(`document.activeElement && document.activeElement.outerHTML.slice(0, 80)`));
    // d. the divider between Chat and the stack dragged 150 px right: Chat and the stack change, nothing else; reload keeps it
    const dv = await box(".dock-div.on.split-x");
    await drag({x: dv.x + 0.5, y: dv.y + 200}, {x: dv.x + 150.5, y: dv.y + 200});
    const d = await rects(); await shot("dock-d-divider");
    console.log("       " + JSON.stringify(d));
    say(near(d.Chat.w, c2.Chat.w + 150, 3) && near(d.Work.w, c2.Work.w - 150, 3) && d.Work.h === c2.Work.h && d["To do"].h === c2["To do"].h, "d. a divider drag: Chat wider, the stack narrower, heights unchanged", {before: c2, after: d});
    await reload(); await keepCsp();
    const d2 = await rects();
    say(JSON.stringify(d2) === JSON.stringify(d), "d. a reload: the same rects (saved as board.dock)", {before: d, after: d2});
    // e. the message box's text and focus survive a drag of Chat (right of Work: Chat gets shorter)
    await b.evalJs(`(() => { const t = document.getElementById("composer"); t.focus(); })()`);
    await b.send("Input.insertText", {text: "half a thought"}); await sleep(200);
    const wk = await box('[data-testid="board.lane.agents"]');
    await drag(await title("chat"), {x: wk.x + wk.w * 0.9, y: wk.y + wk.h / 2});
    const e = await rects(); await shot("dock-e1-chat-moved");
    const kept = JSON.parse(await b.evalJs(`JSON.stringify({value: document.getElementById("composer").value, focus: document.activeElement && document.activeElement.id})`));
    say(e.Chat.x > e.Work.x && near(e.Chat.y, e.Work.y) && kept.value === "half a thought" && kept.focus === "composer", "e. Chat dropped right of Work by its title: its text and focus kept", {e, kept});
    // ... a log scrolled up stays scrolled up through a move (Chat above To do, by the ⋯ menu)
    const upAt = await b.evalJs(`(() => { const l = document.querySelector(".chatlog"); l.scrollTop = Math.round((l.scrollHeight - l.clientHeight) / 3); l.dispatchEvent(new Event("scroll")); return l.scrollTop; })()`); await sleep(300);
    await focusEnter("board.lane.chat.menu");
    await focusEnter("board.lane.chat.target.todos");
    await focusEnter("board.lane.chat.to.top");
    const fromEnd = await b.evalJs(`(l => l.scrollHeight - l.scrollTop - l.clientHeight)(document.querySelector(".chatlog"))`);
    say(upAt > 0 && fromEnd > 40, "e. a log scrolled up is not pulled to the bottom by a move", {upAt, fromEnd});
    // R4: the log at the bottom, Chat made shorter (Chat under Work, a third of the stack): the newest message still in view
    await b.evalJs(`(() => { const l = document.querySelector(".chatlog"); l.scrollTop = l.scrollHeight; l.dispatchEvent(new Event("scroll")); })()`); await sleep(300);
    await focusEnter("board.lane.chat.menu");
    await focusEnter("board.lane.chat.target.agents");
    await focusEnter("board.lane.chat.to.bottom");
    const atEnd = await b.evalJs(`(() => { const l = document.querySelector(".chatlog"); return l.scrollHeight - l.scrollTop - l.clientHeight < 4; })()`);
    const e2 = await rects(); await shot("dock-e2-chat-stacked");
    say(atEnd && near(e2.Chat.y, e2.Work.y + e2.Work.h), "e. Chat moved under Work while at the bottom: still at the bottom", e2);
    // h. Reset layout (the ? sheet's foot): back to (a), and still after a reload
    await b.evalJs(`document.querySelector('[data-testid="board.keys"]').click()`); await sleep(200);
    await b.evalJs(`document.querySelector('[data-testid="board.resetLayout"]').click()`); await sleep(400);
    const h = await rects(); await reload(); const h2 = await rects(); await keepCsp(); await shot("dock-h-reset");
    const row = r => r.Chat && r.Chat.x === 0 && near(r.Chat.w, 400) && r.MRs && near(r.MRs.x + r.MRs.w, 1500) && [r.Chat, r.Work, r["To do"], r.MRs].every(x => x.y === 0);
    say(row(h) && row(h2), "h. Reset layout: the four columns again, and after a reload", {h, h2});
    // review: a sideways drag along the top row's titles lands on that panel (MRs over Work), not across the board's top
    const wt = await title("agents");
    await drag(await title("mrs"), {x: wt.x + 30, y: wt.y});
    const s1 = await rects(); await shot("dock-i-sideways");
    say(s1.Chat.h === s1._board.h && near(s1.MRs.x, s1.Work.x) && s1.MRs.y === 0 && s1.MRs.w < 1400, "i. MRs' title dragged sideways onto Work's title: MRs above Work, not a strip across the board", s1);
    // review: a click on a chip leaves focus there; j then Enter opens the row, it does not press the chip again
    await b.evalJs(`document.querySelector('[data-testid="board.tab.todos"]').click()`); await sleep(300);
    await b.evalJs(`document.querySelector('[data-testid="board.tab.todos"]').click()`); await sleep(300);
    await b.evalJs(`document.querySelector('[data-testid="board.tab.todos"]').focus()`);
    await key("j"); await key("Enter");
    say(!JSON.parse(await b.evalJs(`localStorage.getItem("board.lanes")`)).hidden.includes("todos") && !!(await rects())["To do"], "i. chip clicked, then j and Enter: To do still open (Enter is the row's Open)", await b.evalJs(`localStorage.getItem("board.lanes")`));
    // f. 650: one lane, chips switch (as before); 700 and 834: the tree; at 834 nothing overlaps and a divider moves
    await size(650); await sleep(500);
    const f1 = await rects(); await shot("dock-f1-650");
    say(Object.keys(f1).filter(k => k !== "_board").length === 1 && await b.evalJs(`!document.querySelector(".panes").classList.contains("dock")`), "f. 650 px: one lane, no dock", f1);
    await size(700); await sleep(500);
    const f2 = await rects(); await shot("dock-f2-700");
    say(Object.keys(f2).filter(k => k !== "_board").length === 4 && await b.evalJs(`document.querySelector(".panes").classList.contains("dock")`), "f. 700 px: the dock, four panels", f2);
    await size(834); await sleep(500);
    const f3 = await rects(); await shot("dock-f3-834");
    const ps = Object.entries(f3).filter(([k]) => k !== "_board").map(([, r]) => r);
    const overlap = ps.some((p, i) => ps.some((q, j) => i < j && p.x < q.x + q.w - 1 && q.x < p.x + p.w - 1 && p.y < q.y + q.h - 1 && q.y < p.y + p.h - 1));
    const dv3 = await box(".dock-div.on.split-x");
    await drag({x: dv3.x + 0.5, y: dv3.y + 200}, {x: dv3.x + 40.5, y: dv3.y + 200});
    const f4 = await rects();
    const stacked = f3.Chat.x === 0 && f3.Chat.h === f3._board.h && ["Work", "To do", "MRs"].every(k => f3[k] && near(f3[k].x, f3.Chat.w, 2) && near(f3[k].x + f3[k].w, f3._board.w, 2));
    say(!overlap && stacked && f4.Chat.w !== f3.Chat.w && f4.Work.w !== f3.Work.w, "f. 834 px: too narrow for four columns, so Chat and a stack of the rest (none overlapping), a divider still moves", {f3, f4});
    await keepCsp();
    say(csp.length === 0, "g. no CSP violation in the whole run", csp);
    await b.evalJs(`(() => { try { localStorage.clear(); } catch (e) {} })()`);
  } finally { await b.close(); }
  return failed;
}

// #39 (iPad, 2026-12-12): four lanes on a 1366 px iPad in landscape leave Chat about 341 px; with the app's Speak beside
// it the message box was squeezed to about 115 px. In a narrow composer the box takes its own line and the buttons sit
// under it. The app's bundled board is the only one with Speak (nr-board: scheme and handler), so this run marks the
// page `nr-app` and puts the Speak button ChatPanel draws into the row; the CSS is the real page's. The box must keep
// at least 240 px at 320 / 341 px (Chat's narrowest, four equal lanes), and the row stays one line in a wide lane.
//   node board/tools/shots.mjs <port> --composer <out dir>
async function composerRun(port, out) {
  fs.mkdirSync(out, {recursive: true});
  const b = await launch();
  const url = `http://127.0.0.1:${port}/board/`;
  let failed = 0;
  const say = (ok, what, got) => { if (!ok) failed++; console.log(`${ok ? "ok    " : "FAILED"} ${what}${ok ? "" : ": " + JSON.stringify(got)}`); };
  const dock = chat => ({v: 1, tree: {s: "row", kids: [{w: chat, t: "chat"}, {w: (1 - chat) / 3, t: "agents"}, {w: (1 - chat) / 3, t: "todos"}, {w: (1 - chat) / 3, t: "mrs"}]}, homes: {}});
  const SPEAK = `(() => { document.documentElement.classList.add("nr-app"); const row = document.querySelector(".compose-row"); if (!row.querySelector(".speak")) { const s = document.createElement("button"); s.className = "speak"; s.type = "button"; s.title = "Dictate a message"; s.setAttribute("aria-label", "Speak"); s.setAttribute("aria-pressed", "false"); s.dataset.testid = "ai.chat.speak"; s.textContent = "Speak"; row.insertBefore(s, row.querySelector("#composer")); } })()`;
  const MEASURE = `JSON.stringify((() => { const r = e => { const x = document.querySelector(e).getBoundingClientRect(); return {x: Math.round(x.left), y: Math.round(x.top), w: Math.round(x.width), h: Math.round(x.height)}; }; return {lane: r('[data-testid="board.lane.chat"]'), box: r("#composer"), attach: r(".compose-row .attach"), speak: r(".compose-row .speak"), send: r(".compose-row .send")}; })())`;
  const cases = [{w: 1366, chat: 0.25, name: "4 equal lanes"}, {w: 1366, chat: 320 / 1366, name: "Chat at its narrowest"}, {w: 1920, chat: 0.3, name: "a wide lane"}];
  try {
    for (const c of cases) {
      await b.send("Emulation.setDeviceMetricsOverride", {width: c.w, height: 1024, deviceScaleFactor: 2, mobile: false});
      await b.send("Emulation.setTouchEmulationEnabled", {enabled: true, maxTouchPoints: 5});
      await b.send("Page.navigate", {url}); await sleep(600);
      await b.evalJs(`(() => { localStorage.clear(); localStorage.setItem("board.chat", "1"); localStorage.setItem("board.lanes", ${JSON.stringify(JSON.stringify(STATES.default))}); localStorage.setItem("board.dock", ${JSON.stringify(JSON.stringify(dock(c.chat)))}); })()`);
      await b.send("Page.reload", {ignoreCache: true}); await sleep(2500);
      await b.evalJs(SPEAK); await sleep(200);
      const m = JSON.parse(await b.evalJs(MEASURE));
      const clip = {x: m.lane.x, y: Math.min(m.box.y, m.attach.y) - 60, width: m.lane.w, height: m.lane.y + m.lane.h - Math.min(m.box.y, m.attach.y) + 60, scale: 1};
      const f = path.join(out, `composer-${c.w}-${m.lane.w}.png`);
      fs.writeFileSync(f, Buffer.from((await b.send("Page.captureScreenshot", {format: "png", clip})).data, "base64"));
      console.log(`       ${c.w} ${c.name}: lane ${m.lane.w} px, box ${m.box.w} px, attach ${m.attach.x},${m.attach.y} speak ${m.speak.x},${m.speak.y} send ${m.send.x},${m.send.y}`);
      console.log(`       picture ${f}`);
      const inLane = [m.box, m.attach, m.speak, m.send].every(r => r.x >= m.lane.x && r.x + r.w <= m.lane.x + m.lane.w + 1);
      if (m.lane.w < 440) say(m.box.w >= 240 && inLane && [m.attach, m.speak, m.send].every(r => r.h >= 44 && r.w >= 44), `${c.w}, Chat ${m.lane.w} px (${c.name}): the box keeps ${m.box.w} px (at least 240), Speak, the clip and Send 44 pt, all in the lane`, m);
      else say(m.box.y === m.send.y || Math.abs((m.box.y + m.box.h) - (m.send.y + m.send.h)) <= 1, `${c.w}, Chat ${m.lane.w} px (${c.name}): one line, the box (${m.box.w} px) beside Speak and Send`, m);
    }
    await b.evalJs(`(() => { try { localStorage.clear(); } catch (e) {} })()`);
  } finally { await b.close(); }
  return failed;
}

// To-do #410 (msg #585, iPhone): focusing the message box zoomed the page (WebKit zooms in on a text field under 16 px),
// so the box and Send ran off the right edge. On a phone (320-440 px, touch, a keyboard taking the bottom half) with the
// app's Speak in the row and the box focused: every text field is at least 16 px, the page never scrolls sideways, and
// the box, the clip, Speak and Send are all inside the window. (Headless Chrome does not zoom on focus; the 16 px floor
// is what stops WebKit's zoom, and the app's UI test BoardShellUITests/testFocusingTheBoxKeepsSendOnScreen proves it.)
//   node board/tools/shots.mjs <port> --focus <out dir>
export const PHONE_WIDTHS = [320, 360, 375, 390, 402, 430, 440];
async function focusRun(port, out) {
  fs.mkdirSync(out, {recursive: true});
  const b = await launch();
  const url = `http://127.0.0.1:${port}/board/`;
  let failed = 0;
  const say = (ok, what, got) => { if (!ok) failed++; console.log(`${ok ? "ok    " : "FAILED"} ${what}${ok ? "" : ": " + JSON.stringify(got)}`); };
  const SPEAK = `(() => { document.documentElement.classList.add("nr-app"); const row = document.querySelector(".compose-row"); if (!row.querySelector(".speak")) { const s = document.createElement("button"); s.className = "speak"; s.type = "button"; s.textContent = "Speak"; row.insertBefore(s, row.querySelector("#composer")); } })()`;
  const MEASURE = `JSON.stringify((() => { const r = e => { const n = document.querySelector(e); if (!n) return null; const x = n.getBoundingClientRect(); return {x: Math.round(x.left), w: Math.round(x.width)}; };
    const small = [...document.querySelectorAll("textarea, select, input")].filter(n => !/^(checkbox|radio|file|range|button|submit|hidden)$/.test(n.type)).map(n => [n.className || n.tagName, parseFloat(getComputedStyle(n).fontSize)]).filter(([, s]) => s < 16);
    const se = document.scrollingElement;
    return {coarse: matchMedia("(pointer: coarse)").matches, focus: document.activeElement && document.activeElement.id, font: parseFloat(getComputedStyle(document.getElementById("composer")).fontSize), small,
      sideways: Math.max(se.scrollWidth, document.body.scrollWidth) - innerWidth, vw: innerWidth, box: r("#composer"), attach: r(".compose-row .attach"), speak: r(".compose-row .speak"), send: r(".compose-row .send")}; })())`;
  try {
    for (const w of PHONE_WIDTHS) {
      const h = 900, kb = 380;   // a phone with the keyboard up: the page gets the top part
      await b.send("Emulation.setDeviceMetricsOverride", {width: w, height: h, deviceScaleFactor: 2, mobile: true});
      await b.send("Emulation.setTouchEmulationEnabled", {enabled: true, maxTouchPoints: 5});
      await b.send("Emulation.setEmitTouchEventsForMouse", {enabled: true, configuration: "mobile"});
      await b.send("Emulation.setFocusEmulationEnabled", {enabled: true});   // headless: a focused field acts as on a real screen
      await b.send("Page.navigate", {url}); await sleep(600);
      await b.evalJs(`(() => { localStorage.clear(); localStorage.setItem("board.chat", "1"); })()`);
      await b.send("Page.reload", {ignoreCache: true}); await sleep(2500);
      await b.evalJs(`(() => { const t = document.querySelector(".tab-chat"); if (t) t.click(); })()`); await sleep(300);
      await b.evalJs(SPEAK);
      await b.send("Emulation.setDeviceMetricsOverride", {width: w, height: h - kb, deviceScaleFactor: 2, mobile: true});
      // a tap on the box (as his finger: a script's focus() does not take in a headless page), then a long line typed
      const c = JSON.parse(await b.evalJs(`JSON.stringify(document.getElementById("composer").getBoundingClientRect())`));
      await b.send("Input.dispatchTouchEvent", {type: "touchStart", touchPoints: [{x: c.x + c.width / 2, y: c.y + c.height / 2}]});
      await b.send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []});
      await b.evalJs(`(() => { const t = document.getElementById("composer"); t.value = "a long line of text that would run on and on past the right edge of a phone screen and then one word with no break https://example.com/a/very/long/path/that/never/breaks/at/all"; t.dispatchEvent(new Event("input", {bubbles: true})); })()`);
      await sleep(400);
      const m = JSON.parse(await b.evalJs(MEASURE));
      const f = path.join(out, `focus-${w}.png`);
      fs.writeFileSync(f, Buffer.from((await b.send("Page.captureScreenshot", {format: "png"})).data, "base64"));
      const inside = [m.box, m.attach, m.speak, m.send].filter(Boolean).every(r => r.x >= 0 && r.x + r.w <= m.vw + 1);
      say(m.coarse && m.focus === "composer" && m.font >= 16 && m.small.length === 0 && m.sideways <= 0 && inside && m.send,
        `${w} px, box focused: text ${m.font} px, no field under 16 px, sideways ${m.sideways} px, box ${m.box && m.box.w} px, Send at ${m.send && m.send.x + m.send.w}/${m.vw}`, m);
      console.log(`       picture ${f}`);
      // msgs #657-#659: the phone keyboard's Return is a new line in the box, never a send
      const before = await b.evalJs(`document.getElementById("composer").value`);
      for (const type of ["keyDown", "keyUp"]) await b.send("Input.dispatchKeyEvent", {type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, ...(type === "keyDown" ? {text: "\r"} : {})});
      await sleep(600);
      const after = await b.evalJs(`document.getElementById("composer").value`);
      say(after.startsWith(before) && after.includes("\n"), `${w} px: Return on the phone keyboard made a new line and sent nothing`, {before, after});
    }
    await b.evalJs(`(() => { try { localStorage.clear(); } catch (e) {} })()`);
  } finally { await b.close(); }
  return failed;
}

// To-dos #980/#985: the controls under a finger, the lane bar and the lane titles, on every lane at 390 px (one lane at
// a time, touch) and 1194 px (four lanes, touch and a mouse), Default and Huge. Inline links in text are left out (a
// word in a sentence), as are the row Reply and Answer in Chat, whose 44 px hit area is drawn by ::after.
// Story #322: Changes on a Work row (w1, whose worktree dev.mjs made) at 390 px touch and 1194 px, Default and Huge:
// the files list, a file's diff (its long line wraps: no sideways scroll), a line comment and a file comment saved, and
// the foot's Send; then Changes on the MRs row !41. Every control in the sheet 44 px under a finger (the diff's own line
// rows are dense text, drawn at least 32 px). Pictures of each step. Exit 1 on a failure.
async function diffRun(port, out) {
  fs.mkdirSync(out, {recursive: true});
  const b = await launch(); const url = `http://127.0.0.1:${port}/board/`;
  let failed = 0;
  const say = (ok, what, got) => { if (!ok) failed++; console.log(`${ok ? "ok    " : "FAILED"} ${what}${ok ? "" : ": " + JSON.stringify(got)}`); };
  const shot = async name => { const f = path.join(out, name + ".png"); fs.writeFileSync(f, Buffer.from((await b.send("Page.captureScreenshot", {format: "png"})).data, "base64")); console.log(`       picture ${f}`); };
  const click = async sel => { const ok = await b.evalJs(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return false; e.scrollIntoView({block: "center"}); e.click(); return true; })()`); await sleep(900); return ok; };
  const MEASURE = `JSON.stringify((() => {
    const sheet = document.querySelector(".diff-sheet"), body = sheet && sheet.querySelector(".sheet-body");
    const coarse = matchMedia("(pointer: coarse)").matches;
    const vis = e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const small = !sheet || !coarse ? [] : [...sheet.querySelectorAll("button, textarea")].filter(vis).filter(e => e.getBoundingClientRect().height < (43.5)).map(e => (e.className || e.tagName) + " " + Math.round(e.getBoundingClientRect().height));
    const se = document.scrollingElement, main = sheet && sheet.querySelector(".diff-main");
    return {open: !!sheet, coarse, small, sideways: Math.max(se.scrollWidth, document.body.scrollWidth) - innerWidth, inner: main ? main.scrollWidth - main.clientWidth : 0,
      foot: ((sheet && sheet.querySelector(".diff-foot")) || {}).textContent || "", body: body ? Math.round(body.getBoundingClientRect().width) : 0, vw: innerWidth};
  })())`;
  const open = async (w, h, touch, ts) => {
    await b.send("Emulation.setDeviceMetricsOverride", {width: w, height: h, deviceScaleFactor: 2, mobile: w < 500});
    await b.send("Emulation.setTouchEmulationEnabled", {enabled: touch, maxTouchPoints: touch ? 5 : 1});
    await b.send("Page.navigate", {url}); await sleep(600);
    await b.evalJs(`(() => { localStorage.clear(); localStorage.setItem("board.textSize", ${JSON.stringify(ts)}); })()`);
    await b.send("Page.reload", {ignoreCache: true}); await sleep(2500);
  };
  const comment = async (sel, text) => {
    await click(sel);
    await b.evalJs(`(() => { const t = document.querySelector(".diff-input"); t.value = ${JSON.stringify(text)}; t.dispatchEvent(new Event("input", {bubbles: true})); })()`); await sleep(300);
    await click(`[data-testid="board.diff.save"]`);
  };
  try {
    for (const ts of ["default", "huge"]) for (const [w, h, touch] of [[390, 844, true], [1194, 834, true]]) {
      const tag = `${w}-${ts}`;
      await open(w, h, touch, ts);
      if (w < 500) await b.evalJs(`[...document.querySelectorAll(".tabs .tab")].find(x => x.textContent.trim().startsWith("Work")).click()`);
      await sleep(600);
      await b.evalJs(`(() => { const r = [...document.querySelectorAll(".row.agent")].find(x => x.textContent.includes("Piano store build")); const btn = r && r.querySelector(".row-btn"); if (btn && !r.classList.contains("open")) btn.click(); })()`); await sleep(700);
      say(await click(`[data-testid="ai.agents.changes.w1"]`), `${tag}: the opened Work row has Changes`);
      await sleep(1200);
      let m = JSON.parse(await b.evalJs(MEASURE));
      const list = await b.evalJs(`[...document.querySelectorAll(".diff-file")].map(x => x.textContent).join(" | ")`);
      say(m.open && /limit\.ts/.test(list) && /may hold secrets/.test(list) && /too big/.test(list) && m.sideways <= 0 && m.small.length === 0, `${tag} list: files with counts, .env hidden, the big file says so, no sideways scroll, 44 px controls`, {m, list});
      await shot(`diff-${tag}-1-list`);
      await click(`[data-testid="board.diff.file.src/limit.ts"]`); await sleep(600);
      m = JSON.parse(await b.evalJs(MEASURE));
      say(m.sideways <= 0 && m.inner <= 0 && m.small.length === 0, `${tag} file: the long line wraps (no sideways scroll in the page or the sheet)`, m);
      await shot(`diff-${tag}-2-file`);
      await comment(`[data-testid="board.diff.line.new.8"]`, "Shorter please: one sentence.");
      await comment(`[data-testid="board.diff.fileComment"]`, "Add a test for the burst.");
      m = JSON.parse(await b.evalJs(MEASURE));
      say(/Send 2 comments/.test(m.foot) && m.small.length === 0 && m.sideways <= 0, `${tag} comments: a line and the file, the foot offers Send 2 comments`, m);
      await shot(`diff-${tag}-3-comments`);
      await click(`[data-testid="board.diff.delete"]`);
      const asked = await b.evalJs(`!!document.querySelector('[data-testid="board.diff.deleteAsk"]')`);
      say(asked, `${tag}: Delete asks first`, asked);
      await shot(`diff-${tag}-3b-delete-ask`);
      await click(`[data-testid="board.diff.deleteKeep"]`);
      await click(`[data-testid="board.diff.close"]`);
      const chip = JSON.parse(await b.evalJs(`JSON.stringify((() => { const e = document.querySelector('[data-testid="ai.agents.changes.w1"]'); if (!e) return {text: "", out: 0}; const r = e.getBoundingClientRect(), row = e.closest(".row").getBoundingClientRect(); return {text: e.textContent, out: Math.round(r.right - row.right)}; })())`));
      say(/2 comments/.test(chip.text) && chip.out <= 0, `${tag}: closed with comments waiting, the row's button says how many, inside its card`, chip);
      await click(`[data-testid="ai.agents.changes.w1"]`); await sleep(900);
      await click(`[data-testid="board.diff.discard"]`); await click(`[data-testid="board.diff.discardYes"]`);
      await click(`[data-testid="board.diff.close"]`);
      if (w < 500) await b.evalJs(`[...document.querySelectorAll(".tabs .tab")].find(x => /^(MRs|PRs|Changes)/.test(x.textContent.trim())).click()`);
      await sleep(600);
      say(await click(`[data-testid="ai.changes.diff.shop-api!41"]`), `${tag}: the MRs row !41 has Changes`);
      await sleep(1200);
      m = JSON.parse(await b.evalJs(MEASURE));
      const l2 = await b.evalJs(`(document.querySelector(".diff-facts") || {}).textContent || (document.querySelector(".diff-main") || {}).textContent`);
      say(m.open && /committed work only/.test(l2) && m.sideways <= 0, `${tag} MR: its branch against main, committed work only`, {m, l2});
      await shot(`diff-${tag}-4-mr`);
    }
  } finally { await b.close(); }
  return failed;
}

async function touchRun(port, out) {
  fs.mkdirSync(out, {recursive: true});
  const b = await launch(); const url = `http://127.0.0.1:${port}/board/`;
  let failed = 0;
  const say = (ok, what, got) => { if (!ok) failed++; console.log(`${ok ? "ok    " : "FAILED"} ${what}${ok ? "" : ": " + JSON.stringify(got)}`); };
  const MEASURE = `JSON.stringify((() => {
    const vis = e => { const r = e.getBoundingClientRect(); if (!r.width || !r.height) return false; const s = getComputedStyle(e); if (s.visibility === "hidden" || s.pointerEvents === "none" || +s.opacity === 0) return false; return r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth; };
    const coarse = matchMedia("(pointer: coarse)").matches;
    const small = !coarse ? [] : [...document.querySelectorAll("button, a[href], summary, select, [role=button]")].filter(vis)
      .filter(e => { const a = getComputedStyle(e, "::after"); const hit = a.content !== "none" && a.position === "absolute" ? Math.min(parseFloat(a.height) || 0, parseFloat(a.width) || 0) : 0; return !e.closest(".md, .bubble > :not(.meta)") && !e.matches(".row-reply, .row-extra") && Math.max(e.getBoundingClientRect().height, hit) < 43.5; })
      .map(e => (e.className || e.tagName) + " [" + (e.textContent || e.getAttribute("aria-label") || "").trim().slice(0, 18) + "] " + Math.round(e.getBoundingClientRect().height) + " px");
    // msg #1067: a row's own buttons are drawn small (its hit area is the invisible ::after); a question's answers (Cancel, Stop it) are not row buttons;
    // to-do #1957 (the review of PR #411): an agent row's Stop, Resume, Ask Claude and Reply are drawn 44 px under a finger
    const big = [...document.querySelectorAll(".row button.chip, .row .q-submit")].filter(vis).filter(e => { if (e.closest(".fix-ask, .q-options, .row.agent .row-side, .row.agent .details-actions, .row.agent .details, .row.agent .row-refs")) return false; const r = document.createRange(); r.selectNodeContents(e); return e.getBoundingClientRect().height - r.getBoundingClientRect().height > 16; }).map(e => e.textContent.trim().slice(0, 18) + " " + Math.round(e.getBoundingClientRect().height) + " px");
    const stacked = [...document.querySelectorAll(".row.agent")].filter(vis).filter(r => { const t = [...r.querySelectorAll(":scope > .agent-taps")].filter(vis).map(x => Math.round(x.getBoundingClientRect().top)); return new Set(t).size > 1 && r.getBoundingClientRect().width > 300; }).length;
    const tabs = document.querySelector(".tabs"); const cut = !!tabs && tabs.scrollWidth > tabs.clientWidth + 1;
    const titles = [...document.querySelectorAll(".pane-title")].filter(vis).filter(t => t.scrollWidth > t.clientWidth + 1).map(t => t.textContent);
    const outside = [...document.querySelectorAll(".bubble .reply-btn")].filter(vis).filter(r => { const lane = r.closest(".pane, .chat"); const a = r.getBoundingClientRect(), l = lane.getBoundingClientRect(); return a.left < l.left - 1 || a.right > l.right + 1; }).length;
    return {small, cut, titles, outside, big, stacked};
  })())`;
  const shot = async name => { const f = path.join(out, name + ".png"); fs.writeFileSync(f, Buffer.from((await b.send("Page.captureScreenshot", {format: "png"})).data, "base64")); console.log(`       picture ${f}`); };
  const open = async (w, h, touch, ts, lanes) => {
    await b.send("Emulation.setDeviceMetricsOverride", {width: w, height: h, deviceScaleFactor: 1, mobile: w < 500});
    await b.send("Emulation.setTouchEmulationEnabled", {enabled: touch, maxTouchPoints: touch ? 5 : 1});
    await b.send("Page.navigate", {url}); await sleep(600);
    await b.evalJs(`(() => { localStorage.clear(); localStorage.setItem("board.textSize", ${JSON.stringify(ts)}); ${lanes ? `localStorage.setItem("board.chat", "1"); localStorage.setItem("board.lanes", ${JSON.stringify(JSON.stringify(lanes))});` : ""} })()`);
    await b.send("Page.reload", {ignoreCache: true}); await sleep(2500);
  };
  try {
    for (const ts of ["default", "huge"]) {
      await open(390, 844, true, ts, null);
      const tabs = JSON.parse(await b.evalJs(`JSON.stringify([...document.querySelectorAll(".tabs .tab")].map(x => x.textContent.trim()))`));
      for (const t of tabs) {
        await b.evalJs(`[...document.querySelectorAll(".tabs .tab")].find(x => x.textContent.trim() === ${JSON.stringify(t)}).click()`); await sleep(800);
        if (t.startsWith("Work")) { await b.evalJs(`(() => { const r = document.querySelector(".row.agent:not(.open) .row-btn"); if (r) r.click(); })()`); await sleep(600); } // an opened row shows Ask Claude beside Stop
        const m = JSON.parse(await b.evalJs(MEASURE));
        say(m.small.length === 0 && !m.cut && m.titles.length === 0 && m.big.length === 0 && m.stacked === 0, `390 touch ${ts} ${t}: every control 44 px to a finger, row buttons drawn small and not stacked, every tab shown, no title shortened`, m);
        await shot(`touch-390-${ts}-${t.replace(/[^A-Za-z]/g, "")}`);
      }
      for (const touch of [true, false]) {
        await open(1194, 834, touch, ts, STATES.default);
        if (!touch) {
          const pt = JSON.parse(await b.evalJs(`JSON.stringify((() => { const m = [...document.querySelectorAll(".bubble.theirs")].filter(e => e.getBoundingClientRect().bottom < innerHeight - 60 && e.getBoundingClientRect().top > 0); const e = m[m.length - 1]; if (!e) return null; const r = e.getBoundingClientRect(); return {x: r.left + 10, y: r.top + r.height / 2}; })())`));
          if (pt) { await b.send("Input.dispatchMouseEvent", {type: "mouseMoved", x: pt.x, y: pt.y}); await sleep(300); }
        }
        const m = JSON.parse(await b.evalJs(MEASURE));
        say(m.small.length === 0 && !m.cut && m.titles.length === 0 && m.outside === 0 && m.big.length === 0 && m.stacked === 0, `1194 four lanes ${touch ? "touch" : "mouse"} ${ts}: controls 44 px under a finger, row buttons small and not stacked, no title shortened, Reply inside its lane`, m);
        await shot(`touch-1194-${ts}-${touch ? "touch" : "mouse"}`);
      }
    }
  } finally { await b.close(); }
  return failed;
}

// To-do #1003 (msgs #1067, #1098: "It just takes up its own whole row now. Like that is the problem."): the Work lane at
// 390 px touch (alone), 1194 px four lanes and 1194 px Work alone, Default and Huge, one opened row each time. Checks on
// every Work row on screen: no line holds only buttons (each row button shares its height with text of the row); with
// room (a row 520 px or wider) the buttons sit in the right column, under the model and Details; a running row that is
// not opened is at most 3 lines (title, status, progress bar). Pictures of the Work lane alone. Exit 1 on a failure.
export const ROW_CHECK = `JSON.stringify((() => {
  const vis = e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== "hidden"; };
  const out = {alone: [], left: [], tall: [], over: []};
  for (const row of [...document.querySelectorAll(".row.agent, .row.just-finished")].filter(vis)) {
    const id = row.getAttribute("data-testid") || "";
    const head = (row.querySelector(".row-head") || {getBoundingClientRect: () => ({bottom: row.getBoundingClientRect().top})}).getBoundingClientRect();
    const rr = row.getBoundingClientRect();
    const btns = [...row.querySelectorAll("button.chip, button.destructive, button.send")].filter(vis).filter(b => !b.closest(".row-head, .fix-ask, .details .links, .details .same-wait, .details .diff-chips")); // an opened row's Changes is the first line of its details, a line of its own by design (story #322)
    // to-do #1957: under a finger an agent row's buttons are 44 px; when they do not all fit beside the words they wrap among
    // themselves, the first one still on the words' line (so no line of buttons starts the row's buttons)
    const coarse = matchMedia("(pointer: coarse)").matches;
    // the text of the row outside its buttons, as line boxes
    const texts = [];
    const walk = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    for (let n; (n = walk.nextNode());) { if (!n.textContent.trim() || n.parentElement.closest("button, .fix-ask")) continue; const r = document.createRange(); r.selectNodeContents(n); for (const b of r.getClientRects()) if (b.width && b.height) texts.push(b); }
    const pbars = [...row.querySelectorAll("progress")].filter(vis).map(p => p.getBoundingClientRect());
    for (const b of btns) {
      const r = b.getBoundingClientRect();
      const box = b.closest(".status-text .row-side, .details-actions"), wrapsOk = coarse && row.matches(".agent") && !!box && b !== [...box.querySelectorAll("button.chip")].filter(vis)[0];
      if (!wrapsOk && !texts.concat(pbars).some(t => t.bottom > r.top + 2 && t.top < r.bottom - 2)) out.alone.push(id + " [" + b.textContent.trim() + "]");
      if (r.right > rr.right - 1 || r.left < rr.left + 1) out.over.push(id + " [" + b.textContent.trim() + "] past the row's edge");
      if (rr.width >= 520 && row.matches(".agent") && (r.top < head.bottom - 2 || r.left < rr.left + rr.width / 2)) out.left.push(id + " [" + b.textContent.trim() + "] " + Math.round(r.left) + "-" + Math.round(r.right) + " of " + Math.round(rr.right));
    }
    if (!row.classList.contains("open") && /^(Working|Step|Running)/.test((row.querySelector("[data-testid^='ai.agents.line.']") || {}).textContent || "")) {
      // the head, then each block under it (the body's left column counts its own blocks; the right column none)
      const blocks = [...row.children].filter(vis).filter(c => !c.matches(".row-head, .details")).flatMap(c => c.matches(".row-body") ? [...c.querySelectorAll(":scope > .row-main > *")].filter(vis) : [c]);
      const lines = 1 + blocks.length;
      if (lines > 3) out.tall.push(id + " " + lines + " lines");
    }
  }
  return out;
})())`;
async function rowsRun(port, out) {
  fs.mkdirSync(out, {recursive: true});
  const b = await launch(); const url = `http://127.0.0.1:${port}/board/`;
  let failed = 0;
  const say = (ok, what, got) => { if (!ok) failed++; console.log(`${ok ? "ok    " : "FAILED"} ${what}${ok ? "" : ": " + JSON.stringify(got)}`); };
  const workOnly = {...STATES.default, hidden: ["chat", "todos", "mrs"]};
  const open = async (w, touch, ts, lanes) => {
    await b.send("Emulation.setDeviceMetricsOverride", {width: w, height: 2400, deviceScaleFactor: 2, mobile: w < 500});
    await b.send("Emulation.setTouchEmulationEnabled", {enabled: touch, maxTouchPoints: touch ? 5 : 1});
    await b.send("Page.navigate", {url}); await sleep(600);
    await b.evalJs(`(() => { localStorage.clear(); localStorage.setItem("board.textSize", ${JSON.stringify(ts)}); ${lanes ? `localStorage.setItem("board.chat", "1"); localStorage.setItem("board.lanes", ${JSON.stringify(JSON.stringify(lanes))});` : ""} })()`);
    await b.send("Page.reload", {ignoreCache: true}); await sleep(2500);
    if (!lanes) { await b.evalJs(`(() => { const t = [...document.querySelectorAll(".tabs .tab")].find(x => x.textContent.trim().startsWith("Work")); if (t) t.click(); })()`); await sleep(800); }
    // one row opened (the first running agent), as he would to read it
    await b.evalJs(`(() => { const r = [...document.querySelectorAll(".row.agent:not(.job)")].find(x => /Working|Step/.test(x.textContent)); const o = r && r.querySelector(".row-btn"); if (o) o.click(); })()`); await sleep(600);
  };
  const shot = async (name, finished) => {
    if (finished) { await b.evalJs(`document.querySelector("[data-testid='ai.agents.tab.finished']").click()`); await sleep(800); }
    const m = JSON.parse(await b.evalJs(ROW_CHECK));
    say(m.alone.length === 0 && m.left.length === 0 && m.tall.length === 0 && m.over.length === 0, `${name}: no line of buttons alone, buttons in the right column, a running row at most 3 lines, none past the row's edge`, m);
    const clip = JSON.parse(await b.evalJs(`JSON.stringify((() => { const p = document.querySelector("[data-testid='ai.agents.panel']").closest(".pane, .lane, section") || document.querySelector("[data-testid='ai.agents.panel']"); const r = p.getBoundingClientRect(); return {x: Math.max(0, r.left), y: Math.max(0, r.top), width: Math.min(r.width, innerWidth), height: Math.min(r.height, innerHeight - Math.max(0, r.top))}; })())`));
    const f = path.join(out, name + ".png");
    fs.writeFileSync(f, Buffer.from((await b.send("Page.captureScreenshot", {format: "png", clip: {...clip, scale: 1}})).data, "base64"));
    console.log(`       picture ${f}`);
  };
  try {
    for (const ts of ["default", "huge"]) {
      await open(390, true, ts, null); await shot(`rows-390-touch-${ts}-now`); await shot(`rows-390-touch-${ts}-finished`, true);
      await open(1194, true, ts, STATES.default); await shot(`rows-1194-four-${ts}-now`);
      await open(1194, false, ts, workOnly); await shot(`rows-1194-work-${ts}-now`); await shot(`rows-1194-work-${ts}-finished`, true);
    }
  } finally { await b.close(); }
  return failed;
}

// Story #282 (msg #1482: "Having the whole title there is just broken"): every Work ticket card's header is ONE row: the
// name ("To-do #n"), the title cut to one line with an ellipsis, and Open; the whole title is its hover (title) and
// aria-label. A 200-character title is forced on each card. At 390 touch and 1280, Default and Huge. Exit 1 on a failure.
export const TICKET_CHECK = `JSON.stringify((() => {
  const long = "Left from Changelog fragments for piano-app: Defaults I picked: a fragment counts only when it is added or modified, so the release fold's deletions do not count, and the guard names the file it saw first and then the next one after that";
  const vis = e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const out = {cards: 0, multi: [], notCut: [], noHover: [], openOff: [], wide: [], alone: []};
  for (const head of [...document.querySelectorAll(".ticket-head")].filter(vis)) {
    const id = (head.closest(".ticket") || {getAttribute: () => "?"}).getAttribute("data-testid");
    const t = head.querySelector(".ticket-title"), name = head.querySelector(".ticket-name"), open = head.querySelector(".ticket-link"); // to-do #2307: "#41" is the link; no Open button
    if (!t) continue;
    out.cards++;
    const before = t.getAttribute("title") && t.getAttribute("aria-label");
    t.textContent = long; t.title = long; t.setAttribute("aria-label", long);
    const h = head.getBoundingClientRect(), tr = t.getBoundingClientRect(), nr = name.getBoundingClientRect();
    const lh = parseFloat(getComputedStyle(t).lineHeight) || 20;
    if (tr.height > lh * 1.5) out.multi.push(id + " title " + Math.round(tr.height) + "px tall");
    if (!(t.scrollWidth > t.clientWidth) || getComputedStyle(t).textOverflow !== "ellipsis") out.notCut.push(id);
    if (!before) out.noHover.push(id);
    if (!open) out.openOff.push(id + " no # link");
    else if (vis(open)) { const o = open.getBoundingClientRect(); if (Math.abs(o.top + o.height / 2 - (tr.top + tr.height / 2)) > 14 || o.right > h.right + 1 || (matchMedia("(pointer: coarse)").matches && o.height < 43.5)) out.openOff.push(id + " link at " + Math.round(o.top) + " vs title " + Math.round(tr.top) + ", " + Math.round(o.height) + " px tall"); }
    if (head.querySelector(".ticket-open")) out.openOff.push(id + " still has an Open button");
    const rp = head.querySelector(".ticket-reply"); if (rp && matchMedia("(pointer: coarse)").matches && rp.getBoundingClientRect().height < 43.5) out.openOff.push(id + " Reply " + Math.round(rp.getBoundingClientRect().height) + " px tall");
    if (head.scrollWidth > head.clientWidth + 1) out.wide.push(id);
    // to-do #2663: Reply shares its line with the title or a fact of the card, never a line of its own
    if (rp && vis(rp)) { const r = (rp.querySelector(".act-face") && vis(rp.querySelector(".act-face")) ? rp.querySelector(".act-face") : rp).getBoundingClientRect(), mid = r.top + r.height / 2;
      if (![t, ...head.querySelectorAll(".ticket-facts > *")].some(e => { const q = e.getBoundingClientRect(); return vis(e) && q.top <= mid && q.bottom >= mid; })) out.alone.push(id); }
  }
  // an opened to-do: Reply on the title's line, its words small on every tab
  for (const r of [...document.querySelectorAll(".row.todo > .row-head")].filter(vis)) { const b = r.querySelector(".row-reply"), l = r.querySelector(".lead"); if (b && l && !r.querySelector(".row-extra") && (r.parentElement.classList.contains("open") || r.querySelector(".row-back"))) { const q = b.getBoundingClientRect(), n = l.getBoundingClientRect(), m = q.top + q.height / 2; if (m < n.top || m > n.bottom) out.alone.push("to-do " + r.textContent.slice(0, 30)); } }
  // the Later button of a to-do group shares its name's line
  for (const g of [...document.querySelectorAll(".todo-group-head")].filter(vis)) { const mv = g.querySelector(".todo-group-move"), nm = g.querySelector(".todo-group-name"); if (mv && nm) { const a = mv.getBoundingClientRect(), n = nm.getBoundingClientRect(); if (a.top >= n.bottom || a.right > g.getBoundingClientRect().right + 1) out.alone.push("group " + nm.textContent); } }
  return out;
})())`;
async function ticketsRun(port, out) {
  fs.mkdirSync(out, {recursive: true});
  seedTicketTitle(port);
  const b = await launch(); const url = `http://127.0.0.1:${port}/board/`;
  let failed = 0;
  const say = (ok, what, got) => { if (!ok) failed++; console.log(`${ok ? "ok    " : "FAILED"} ${what}${ok ? "" : ": " + JSON.stringify(got)}`); };
  const workOnly = {...STATES.default, hidden: ["chat", "todos", "mrs"]};
  try {
    for (const ts of ["default", "huge"]) for (const [w, touch] of [[390, true], [1100, false], [1280, false]]) { // 1100: four lanes, each narrow
      await b.send("Emulation.setDeviceMetricsOverride", {width: w, height: 2400, deviceScaleFactor: 2, mobile: w < 500});
      await b.send("Emulation.setTouchEmulationEnabled", {enabled: touch, maxTouchPoints: touch ? 5 : 1});
      await b.send("Page.navigate", {url}); await sleep(600);
      await b.evalJs(`(() => { localStorage.clear(); localStorage.setItem("board.textSize", ${JSON.stringify(ts)}); ${w >= 500 ? `localStorage.setItem("board.chat", "1"); localStorage.setItem("board.lanes", ${JSON.stringify(JSON.stringify(w === 1100 ? STATES.default : workOnly))});` : ""} })()`);
      await b.send("Page.reload", {ignoreCache: true}); await sleep(2500);
      if (w < 500) { await b.evalJs(`(() => { const t = [...document.querySelectorAll(".tabs .tab")].find(x => x.textContent.trim().startsWith("Work")); if (t) t.click(); })()`); await sleep(800); }
      const m = JSON.parse(await b.evalJs(TICKET_CHECK)); await sleep(200);
      say(m.cards >= 2 && !m.multi.length && !m.notCut.length && !m.noHover.length && !m.openOff.length && !m.wide.length && !m.alone.length, `${w}px ${ts}: ${m.cards} ticket cards, Reply never on a line of its own, a long title on one line with an ellipsis, hover and aria-label, the #n link on the title row, 44 px on touch`, m);
      const f = path.join(out, `tickets-${w}-${ts}.png`);
      fs.writeFileSync(f, Buffer.from((await b.send("Page.captureScreenshot", {format: "png", clip: {x: 0, y: 0, width: w, height: 900, scale: 1}})).data, "base64"));
      console.log(`       picture ${f}`);
    }
  } finally { await b.close(); }
  return failed;
}

// To-do #1272 ("Some of these to-dos are nasty. They can't be shrunk down to one line or even two lines"): every closed
// To-do row on screen is at most 2 lines (the title at most 2, the meta 1 beside it, nothing under the head), "+N" is
// the number of hidden chips, the row is as wide as its lane; a click on a long title opens the row (aria-expanded true,
// the detail drawn, every chip shown) and a second click closes it again.
export const TODO_CHECK = `JSON.stringify((() => {
  const vis = e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).display !== "none"; };
  const out = {rows: 0, tall: [], under: [], meta: [], more: [], narrow: [], finger: [], plus: 0};
  for (const row of [...document.querySelectorAll(".row.todo:not(.open)")].filter(vis)) {
    out.rows++;
    const id = row.getAttribute("data-testid");
    const t = row.querySelector(".title-text"), lh = parseFloat(getComputedStyle(t).lineHeight) || 20;
    if (t.getBoundingClientRect().height > 2 * lh + 2) out.tall.push(id + " title " + Math.round(t.getBoundingClientRect().height) + " px, line " + lh);
    const head = row.querySelector(".row-head"), meta = row.querySelector(".row-meta");
    const kids = [...meta.children].filter(vis);
    const tops = new Set(kids.map(k => Math.round(k.getBoundingClientRect().top + k.getBoundingClientRect().height / 2)));
    if ([...tops].some(a => [...tops].some(b => Math.abs(a - b) > 4))) out.meta.push(id + " meta on " + tops.size + " lines");
    const hr = head.getBoundingClientRect();
    // the head is the taller of: 2 title lines, the meta line, the box (with its touch margins: 44 px to a finger)
    const outer = e => { if (!e) return 0; const s = getComputedStyle(e); return e.getBoundingClientRect().height + parseFloat(s.marginTop) + parseFloat(s.marginBottom); };
    // to-do #2139: in a narrow lane under a finger, and beside a worded button (Bring back, Answer in Chat), the meta is a
    // line of its own under the title
    const box = outer(row.querySelector(".lead > .tick, .lead > .src-link")), btns = [...head.querySelectorAll(".row-back, .row-extra")], twoLines = getComputedStyle(head).display === "grid" || btns.length > 0;
    const cap = (twoLines ? Math.max(2 * lh, box) + Math.max(outer(meta), ...btns.map(outer)) + 6 + (+getComputedStyle(document.documentElement).getPropertyValue("--ts") > 1.2 && btns.length ? Math.max(...btns.map(outer)) + 6 : 0) : Math.max(2 * lh, outer(meta), box)) + 4; // at Huge in a narrow lane the worded buttons may wrap to a line under the tags
    if (hr.height > cap) out.tall.push(id + " head " + Math.round(hr.height) + " px, at most " + Math.round(cap));
    const below = [...row.children].filter(c => c !== head && vis(c) && getComputedStyle(c).position !== "absolute");
    if (below.length) out.under.push(id + ": " + below.map(c => c.className).join(", "));
    const more = meta.querySelector(".meta-more"), hidden = [...meta.children].filter(c => c !== more && c.style.display === "none").length;
    const n = more && more.textContent ? +more.textContent.slice(1) : 0;
    if (n !== hidden) out.more.push(id + " +" + n + " but " + hidden + " hidden");
    if (n) out.plus++;
    // review: under a finger, "+N" answers 44 px tall (its ::after is not clipped by the one-line meta); a next row's
    // floating bar (.row-act, drawn over the gap) may win there
    if (n && matchMedia("(pointer: coarse)").matches) { const r = more.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2; for (const dy of [-20, 20]) { if (y + dy < 0 || y + dy >= innerHeight) continue; const e = document.elementFromPoint(x, y + dy); if (e !== more && (!e || e.closest(".row.todo") === row)) out.finger.push(id + " +N at " + dy + " px: " + (e ? e.className : "nothing")); } }
    if (more && (more.tabIndex !== -1 || more.getAttribute("aria-hidden") !== "true")) out.finger.push(id + " +N in the tab order");
    if (kids.some(k => k.getBoundingClientRect().right > meta.getBoundingClientRect().right + 1)) out.meta.push(id + " a chip cut off at the edge");
    const lane = row.closest(".rows") || row.parentElement;
    if (row.getBoundingClientRect().width < lane.getBoundingClientRect().width - 40) out.narrow.push(id + " " + Math.round(row.getBoundingClientRect().width) + " of " + Math.round(lane.getBoundingClientRect().width));
  }
  return out;
})())`;
async function todosRun(port, out) {
  fs.mkdirSync(out, {recursive: true});
  const b = await launch(); const url = `http://127.0.0.1:${port}/board/`;
  let failed = 0;
  const say = (ok, what, got) => { if (!ok) failed++; console.log(`${ok ? "ok    " : "FAILED"} ${what}${ok ? "" : ": " + JSON.stringify(got)}`); };
  const todosOnly = {...STATES.default, hidden: ["chat", "agents", "mrs"]};
  const open = async (w, touch, ts, lanes) => {
    await b.send("Emulation.setDeviceMetricsOverride", {width: w, height: 1600, deviceScaleFactor: 1, mobile: w < 500});
    await b.send("Emulation.setTouchEmulationEnabled", {enabled: touch, maxTouchPoints: touch ? 5 : 1});
    await b.send("Page.navigate", {url}); await sleep(600);
    await b.evalJs(`(() => { localStorage.clear(); localStorage.setItem("board.textSize", ${JSON.stringify(ts)}); ${lanes ? `localStorage.setItem("board.chat", "1"); localStorage.setItem("board.lanes", ${JSON.stringify(JSON.stringify(lanes))});` : ""} })()`);
    await b.send("Page.reload", {ignoreCache: true}); await sleep(2500);
    if (!lanes) { await b.evalJs(`(() => { const t = [...document.querySelectorAll(".tabs .tab")].find(x => /^To.?do/i.test(x.textContent.trim())); if (t) t.click(); })()`); await sleep(800); }
  };
  const tab = async slug => { await b.evalJs(`(() => { const t = document.querySelector("[data-testid='ai.todos.tab.${slug}']"); if (t) t.click(); })()`); await sleep(700); };
  const shot = async name => {
    const clip = JSON.parse(await b.evalJs(`JSON.stringify((() => { const p = document.querySelector("[data-testid='ai.todos.panel']"); const q = p.closest(".pane, .lane, section") || p; const r = q.getBoundingClientRect(); return {x: Math.max(0, r.left), y: Math.max(0, r.top), width: Math.min(r.width, innerWidth), height: Math.min(r.height, innerHeight - Math.max(0, r.top))}; })())`));
    const f = path.join(out, name + ".png");
    fs.writeFileSync(f, Buffer.from((await b.send("Page.captureScreenshot", {format: "png", clip: {...clip, scale: 1}})).data, "base64"));
    console.log(`       picture ${f}`);
  };
  const check = async name => {
    for (const slug of ["claude", "open", "later"]) {
      await tab(slug);
      const m = JSON.parse(await b.evalJs(TODO_CHECK));
      say((m.rows > 0 || slug === "later") && !m.tall.length && !m.under.length && !m.meta.length && !m.more.length && !m.narrow.length && !m.finger.length, `${name} ${slug}: ${m.rows} closed rows at most 2 lines, meta one line, +N right (${m.plus} rows with +N), rows as wide as the lane`, m);
      await shot(`todos-${name}-${slug}`);
    }
    // the longest title: a click opens it (aria-expanded, the detail, no +N), a second closes it
    await tab("claude");
    const oc = JSON.parse(await b.evalJs(`(async () => {
      const wait = () => new Promise(r => setTimeout(r, 400));
      const btn = () => [...document.querySelectorAll(".row.todo .title.opener")].sort((a, b) => b.textContent.length - a.textContent.length)[0];
      const row = () => btn().closest(".row.todo");
      const before = row().getBoundingClientRect().height;
      btn().click(); await wait();
      const o = {before, opened: row().getBoundingClientRect().height, expanded: btn().getAttribute("aria-expanded"), detail: !!row().querySelector(".todo-detail"), hidden: [...row().querySelectorAll(".row-meta > *")].filter(c => c.style.display === "none").length, focus: document.activeElement === btn()};
      btn().click(); await wait();
      o.closed = row().getBoundingClientRect().height; o.after = btn().getAttribute("aria-expanded"); o.gone = !row().querySelector(".todo-detail");
      return JSON.stringify(o);
    })()`));
    say(oc.expanded === "true" && oc.detail && oc.hidden === 0 && oc.opened > oc.before && oc.after === "false" && oc.gone && Math.abs(oc.closed - oc.before) < 2, `${name}: a click opens the longest row (aria-expanded, detail, every chip) and a second closes it`, oc);
    // the keyboard: focus the title, Enter opens it, Enter closes it
    const kb = JSON.parse(await b.evalJs(`(async () => { const b = document.querySelector(".row.todo .title.opener"); b.focus(); return JSON.stringify({id: b.getAttribute("data-testid")}); })()`));
    for (const k of [0, 1]) { await b.send("Input.dispatchKeyEvent", {type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r"}); await b.send("Input.dispatchKeyEvent", {type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13}); await sleep(400); kb["after" + k] = await b.evalJs(`document.querySelector("[data-testid='${kb.id}']").getAttribute("aria-expanded")`); }
    say(kb.after0 === "true" && kb.after1 === "false", `${name}: Enter on a focused title opens and closes it`, kb);
  };
  try {
    for (const ts of ["default", "huge"]) {
      await open(390, true, ts, null); await check(`390-touch-${ts}`);
      await open(1194, false, ts, STATES.default); await check(`1194-four-${ts}`);
      await open(1194, false, ts, todosOnly); await check(`1194-alone-${ts}`);
      await open(2400, false, ts, todosOnly); await check(`2400-alone-${ts}`);
    }
  } finally { await b.close(); }
  return failed;
}

// Story #213: chat history past the bridge's 200. Seed the throwaway bridge with more than 200 notes whose words carry
// `marker` first (e.g. 300 POST /v1/inbox {text: "<marker> n", app: "chat"}); this counts them as the board shows them.
async function historyRun(port, out, marker = "Older note number", want = 0) {
  fs.mkdirSync(out, {recursive: true});
  const b = await launch(); const url = `http://127.0.0.1:${port}/board/`;
  let failed = 0;
  const say = (ok, what, got) => { if (!ok) failed++; console.log(`${ok ? "ok    " : "FAILED"} ${what}${ok ? "" : ": " + JSON.stringify(got)}`); };
  const shot = async name => { const f = path.join(out, name + ".png"); fs.writeFileSync(f, Buffer.from((await b.send("Page.captureScreenshot", {format: "png"})).data, "base64")); console.log(`       picture ${f}`); };
  const COUNT = `JSON.stringify((() => { const t = [...document.querySelectorAll(".bubble")].map(e => e.textContent).filter(x => x.includes(${JSON.stringify(marker)})); return {n: t.length, distinct: new Set(t.map(x => (x.match(/${marker.replace(/[^\w ]/g, "")} (\\d+)/) || [])[1])).size, more: !!document.querySelector('[data-testid="ai.chat.older"]')}; })())`;
  const older = async () => { for (let i = 0; i < 20; i++) { const c = JSON.parse(await b.evalJs(COUNT)); if (!c.more) return c; await b.evalJs(`document.querySelector('[data-testid="ai.chat.older"]').click()`); await sleep(900); } return JSON.parse(await b.evalJs(COUNT)); };
  const toTop = () => b.evalJs(`(() => { const m = document.querySelector('[data-testid="ai.chat.older"]') || document.querySelector(".bubble"); if (m) m.scrollIntoView({block: "start"}); })()`);
  const open = async (w, h, touch, ts, fresh) => {
    await b.send("Emulation.setDeviceMetricsOverride", {width: w, height: h, deviceScaleFactor: 1, mobile: w < 500});
    await b.send("Emulation.setTouchEmulationEnabled", {enabled: touch, maxTouchPoints: touch ? 5 : 1});
    await b.send("Page.navigate", {url}); await sleep(600);
    await b.evalJs(`(async () => { localStorage.clear(); localStorage.setItem("board.textSize", ${JSON.stringify(ts)}); localStorage.setItem("board.lanes", ${JSON.stringify(JSON.stringify(STATES.default))}); ${fresh ? `await new Promise(r => { const d = indexedDB.deleteDatabase("roundhouse-board-history"); d.onsuccess = d.onerror = d.onblocked = () => r(); }); await new Promise(r => { const d = indexedDB.deleteDatabase("roundhouse-board-kept"); d.onsuccess = d.onerror = d.onblocked = () => r(); });` : ""} })()`);
    await b.send("Page.reload", {ignoreCache: true}); await sleep(2800);
    if (w < 500) { await b.evalJs(`(() => { const t = [...document.querySelectorAll(".tabs .tab")].find(x => x.textContent.trim().startsWith("Chat")); if (t) t.click(); })()`); await sleep(700); }
  };
  try {
    await b.send("Network.enable");
    let total = want;
    for (const ts of ["default", "huge"]) for (const [w, h, touch] of [[390, 844, true], [1194, 834, false]]) {
      const tag = `${w}-${ts}`;
      await open(w, h, touch, ts, true); // a new device: nothing kept
      const first = JSON.parse(await b.evalJs(COUNT));
      say(first.more, `${tag}: a new device offers Show older`, first);
      await toTop(); await shot(`history-${tag}-top`);
      const all = await older();
      if (!total) total = all.n;
      say(all.n === total && all.distinct === total && all.n > 200, `${tag}: Show older pages back through the bridge's archive to the first, each row once (${all.n})`, all);
      await toTop(); await shot(`history-${tag}-first`);
      // Settings > General: how much this device keeps
      await b.evalJs(`document.querySelector('[data-testid="board.settingsBtn"]').click()`); await sleep(500);
      await b.evalJs(`(() => { const t = document.querySelector('[data-testid="board.settingsTab.general"]'); if (t) t.click(); })()`); await sleep(700);
      await b.evalJs(`(() => { const e = document.querySelector('[data-testid="board.history"]'); if (e) e.scrollIntoView({block: "center"}); })()`); await sleep(200);
      let line = "";
      for (let i = 0; i < 25 && (!line || line.startsWith("Counting")); i++) { line = await b.evalJs(`(document.querySelector('[data-testid="board.historyLine"]') || {}).textContent || ""`); if (line.startsWith("Counting")) await sleep(200); }
      say(/^\d[\d,]* messages kept \(\d+(\.\d)? (KB|MB)\)\. Keeps up to 20,000 messages or 50 MB; after that the oldest are removed\.$/.test(line) && +line.replace(/,/g, "").split(" ")[0] >= total, `${tag}: Settings > General says how much is kept: "${line}"`, line);
      await shot(`history-${tag}-settings`);
      await b.evalJs(`document.querySelector('[data-testid="board.settingsClose"]').click()`); await sleep(300);
      // no bridge: what this device kept draws, and Show older pages through it
      await b.send("Network.setBlockedURLs", {urls: ["*/v1/*"]});
      await b.send("Page.reload", {ignoreCache: false}); await sleep(2800);
      if (w < 500) { await b.evalJs(`(() => { const t = [...document.querySelectorAll(".tabs .tab")].find(x => x.textContent.trim().startsWith("Chat")); if (t) t.click(); })()`); await sleep(700); }
      let offline = false; // the header says so once the bridge has missed its rounds
      for (let i = 0; i < 40 && !offline; i++) { offline = await b.evalJs(`/Offline|not answering/.test(document.querySelector("header, .header, body").innerText)`); if (!offline) await sleep(500); }
      say(offline, `${tag} with no bridge: the header says Offline`, offline);
      const off = JSON.parse(await b.evalJs(COUNT));
      say(off.n >= 100, `${tag} with no bridge: the newest kept rows draw (${off.n})`, off);
      const offAll = await older();
      say(offAll.n === total && offAll.distinct === total, `${tag} with no bridge: Show older pages through this device's own history (${offAll.n})`, offAll);
      await toTop(); await shot(`history-${tag}-offline`);
      await b.send("Network.setBlockedURLs", {urls: []});
      await b.send("Page.reload", {ignoreCache: false}); await sleep(3200);
      if (w < 500) { await b.evalJs(`(() => { const t = [...document.querySelectorAll(".tabs .tab")].find(x => x.textContent.trim().startsWith("Chat")); if (t) t.click(); })()`); await sleep(700); }
      const back = JSON.parse(await b.evalJs(COUNT));
      const backAll = await older();
      say(back.n > 0 && backAll.n === total && backAll.distinct === total, `${tag} back online: the bridge's rows merge in with no duplicates (${backAll.n})`, backAll);
    }
  } finally { await b.close(); }
  return failed;
}

// Story #152: Save transcript. A headless browser has no share sheet, so each save is a download; the page's own
// download click is caught (its file name and words kept in window.__saved) so the file can be read back.
async function transcriptRun(port, out) {
  fs.mkdirSync(out, {recursive: true});
  const b = await launch(); const url = `http://127.0.0.1:${port}/board/`;
  let failed = 0;
  const say = (ok, what, got) => { if (!ok) failed++; console.log(`${ok ? "ok    " : "FAILED"} ${what}${ok ? "" : ": " + JSON.stringify(got)}`); };
  const shot = async name => { const f = path.join(out, name + ".png"); fs.writeFileSync(f, Buffer.from((await b.send("Page.captureScreenshot", {format: "png"})).data, "base64")); console.log(`       picture ${f}`); };
  // (the blob is read where it is made: the board's CSP lets no fetch read a blob: address)
  const CATCH = `(() => { window.__saved = []; const blobs = new Map(), mk = URL.createObjectURL.bind(URL); URL.createObjectURL = x => { const u = mk(x); blobs.set(u, x); return u; }; const o = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function () { if (this.download && blobs.has(this.href)) { const name = this.download; blobs.get(this.href).text().then(text => window.__saved.push({name, text})); return; } return o.call(this); }; })()`;
  const note = () => b.evalJs(`(document.querySelector('[data-testid="board.transcriptNote"]') || {}).textContent || ""`);
  const save = async () => {
    const n0 = +(await b.evalJs("window.__saved.length"));
    await b.evalJs(`document.querySelector('[data-testid="board.transcriptSave"]').click()`);
    for (let i = 0; i < 40; i++) { await sleep(200); if (await note()) break; }
    await sleep(300);
    const files = JSON.parse(await b.evalJs("JSON.stringify(window.__saved)"));
    return {note: await note(), file: files.length > n0 ? files[files.length - 1] : null};
  };
  let mine = "";
  const show = () => b.evalJs(`(() => { const e = document.querySelector('[data-testid="board.transcript"]'); if (e) e.scrollIntoView({block: "center"}); })()`);
  try {
    for (const ts of ["default", "huge"]) for (const [w, h, touch] of [[390, 844, true], [1194, 834, false]]) {
      const tag = `${w}-${ts}`;
      await b.send("Emulation.setDeviceMetricsOverride", {width: w, height: h, deviceScaleFactor: 1, mobile: w < 500});
      await b.send("Emulation.setTouchEmulationEnabled", {enabled: touch, maxTouchPoints: touch ? 5 : 1});
      await b.send("Page.navigate", {url}); await sleep(600);
      await b.evalJs(`(() => { localStorage.clear(); localStorage.setItem("board.textSize", ${JSON.stringify(ts)}); localStorage.setItem("board.settingsTab", "general"); })()`);
      await b.send("Page.reload", {ignoreCache: true}); await sleep(2500);
      await b.evalJs(CATCH);
      // a message of his own, sent as the board sends one, so the file has both sides
      if (!mine) { // once a run (the board's sends are rate limited): a message of his, sent as the board sends one
        mine = "My own words for the transcript " + Date.now();
        // node:http, not fetch: fetch adds its own sec-fetch headers, and the board's key comes only with a page load
        const raw = (method, p, headers, body) => new Promise((resolve, reject) => { const q = http.request({host: "127.0.0.1", port, method, path: p, agent: false, headers: {host: "127.0.0.1:" + port, ...headers, ...(body ? {"content-length": Buffer.byteLength(body)} : {})}}, res => { let t = ""; res.setEncoding("utf8"); res.on("data", d => { t += d; }); res.on("end", () => resolve({status: res.statusCode, text: t})); }); q.on("error", reject); q.end(body); });
        const key = (/name="board-key" content="([^"]*)"/.exec((await raw("GET", "/board/", {})).text) || [])[1];
        const status = (await raw("POST", "/v1/terminal", {"x-board-key": key, "sec-fetch-site": "same-origin", origin: `http://127.0.0.1:${port}`, "content-type": "application/json"}, JSON.stringify({text: mine}))).status;
        say(status === 200, `his message sent (${status})`, status);
      }
      await b.evalJs(`document.querySelector('[data-testid="board.settingsBtn"]').click()`); await sleep(500);
      await b.evalJs(`(() => { const t = document.querySelector('[data-testid="board.settingsTab.general"]'); if (t) t.click(); })()`); await sleep(500);
      await show();
      const line = await b.evalJs(`(document.querySelector('[data-testid="board.transcriptLine"]') || {}).textContent || ""`);
      say(line.startsWith("Not saved from this device yet"), `${tag}: a new device has not saved yet: "${line}"`, line);
      const box = JSON.parse(await b.evalJs(`JSON.stringify((() => { const r = document.querySelector('[data-testid="board.transcriptSave"]').getBoundingClientRect(); return {w: r.width, h: r.height, right: r.right, vw: innerWidth}; })())`));
      say(box.h >= 44 && box.right <= box.vw, `${tag}: Save transcript is ${Math.round(box.w)} x ${Math.round(box.h)} px, inside the window`, box);
      await shot(`transcript-${tag}-before`);
      const one = await save();
      say(/^Saved \d+ messages?\. The file is in your downloads\./.test(one.note), `${tag}: the first save: "${one.note}"`, one.note);
      say(!!one.file && /^roundhouse-chat-\d{4}-\d\d-\d\d-\d{6}\.md$/.test(one.file.name) && one.file.text.startsWith("# Chat transcript") && one.file.text.includes("**You**") && one.file.text.includes("**Claude**") && !one.file.text.includes("<context>"), `${tag}: the file is Markdown with his messages and Claude's (${one.file && one.file.name})`, one.file && one.file.text.slice(0, 300));
      await show(); await shot(`transcript-${tag}-saved`);
      const marker = "Added after the first save " + tag;
      await fetch(`http://127.0.0.1:${port}/v1/inbox`, {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify({text: marker, app: "chat"})});
      const two = await save();
      say(two.note.startsWith("Saved 1 message."), `${tag}: the second save holds only the new note: "${two.note}"`, two.note);
      say(!!two.file && two.file.text.includes(marker) && (two.file.text.match(/\*\*(You|Claude)\*\*/g) || []).length === 1, `${tag}: the second file has just that note`, two.file && two.file.text);
      const three = await save();
      say(three.note === "Nothing new since your last save." && !three.file, `${tag}: a third save: "${three.note}"`, three);
      await show(); await shot(`transcript-${tag}-nothing-new`);
      const after = await b.evalJs(`(document.querySelector('[data-testid="board.transcriptLine"]') || {}).textContent || ""`);
      say(after.startsWith("Last saved from this device today at"), `${tag}: the line says when: "${after}"`, after);
      const whole = await b.evalJs(`(() => { const e = document.querySelector('[data-testid="board.transcriptWhole"]'); if (!e) return ""; e.click(); return "x"; })()`);
      for (let i = 0; i < 40 && whole; i++) { await sleep(200); if ((await note()).startsWith("Saved") && (await note()).length) break; }
      await sleep(500);
      const all = JSON.parse(await b.evalJs("JSON.stringify(window.__saved)")).at(-1);
      say(!!whole && !!all && all.text.includes(marker) && all.text.includes(mine) && all.text.startsWith("# Chat transcript\n"), `${tag}: Save whole conversation saves it all again: "${await note()}"`, all && all.text.slice(0, 200));
      await show(); await shot(`transcript-${tag}-whole`);
    }
  } finally { await b.close(); }
  return failed;
}

// To-do #1257 ("sometimes I grab with my thumb and nothing happens"), on the real page at 390 x 844 with touch, a long
// Story #281 (#1469: dictation on the iPhone "has a lot of pauses"): the page's side of live dictation, measured. A
// 390 px touch phone, Chat with 300 notes, the CPU slowed 4x (about a phone's), and the app's dictation faked: `nr-native`
// events every 200 ms, each the whole text so far as Apple's partials are, 150 words. Prints how long the page takes per
// event (median, p95, max), how late the box shows each update after it was due (median, max: a growing backlog is the
// "pause"), and the longest gap between two updates of the box; checks the newest words are in view at the end.
// `--paced`: as the app sends since story #281 (one event in flight, newer ones merged), else every event as main did.
//   node board/tools/shots.mjs <port> --dictation <out dir> [--paced] [--words 150] [--every 200] [--cpu 4]
async function dictationRun(port, out, args = []) {
  fs.mkdirSync(out, {recursive: true});
  const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? +args[i + 1] : d; };
  const paced = args.includes("--paced"), words = opt("--words", 150), every = opt("--every", 200), cpu = opt("--cpu", 4);
  const b = await launch(); const url = `http://127.0.0.1:${port}/board/`;
  let failed = 0;
  const say = (ok, what, got) => { if (!ok) failed++; console.log(`${ok ? "ok    " : "FAILED"} ${what}${ok ? "" : ": " + JSON.stringify(got)}`); };
  const post = (text, from) => fetch(`http://127.0.0.1:${port}/v1/inbox`, {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify({text, from, app: "chat"})});
  const tag = paced ? "paced" : "every";
  try {
    const have = await fetch(`http://127.0.0.1:${port}/v1/inbox`).then(r => r.json()).then(j => j.last || 0).catch(() => 0);   // a second run adds none
    for (let i = have; i < 300; i++) await post(`Note ${i + 1}: **Claude** reports with \`code\`, a [link](https://example.org) and\n- a list item\n- another one long enough to wrap on a phone screen`, "terminal");
    await b.send("Emulation.setDeviceMetricsOverride", {width: 390, height: 844, deviceScaleFactor: 2, mobile: true});
    await b.send("Emulation.setTouchEmulationEnabled", {enabled: true, maxTouchPoints: 5});
    await b.send("Page.navigate", {url}); await sleep(600);
    await b.evalJs(`localStorage.clear()`);
    await b.send("Page.reload", {ignoreCache: true}); await sleep(2800);
    await b.evalJs(`(() => { const t = [...document.querySelectorAll(".tabs .tab")].find(x => x.textContent.trim().startsWith("Chat")); if (t) t.click(); })()`); await sleep(1500);
    await b.send("Emulation.setCPUThrottlingRate", {rate: cpu});
    const SPOKEN = Array.from({length: words}, (_, i) => ["so", "the", "thing", "I", "want", "is", "for", "words", "to", "show", "up", "while", "I", "speak", "them"][i % 15]).join(" ");
    const r = JSON.parse(await b.evalJs(`(async () => {
      const box = () => document.getElementById("composer");
      const ev = d => window.dispatchEvent(new CustomEvent("nr-native", {detail: Object.assign({kind: "dictation", listening: true, refining: false, note: "", was: null, text: null}, d)}));
      const words = ${JSON.stringify(SPOKEN)}.split(" "), every = ${every}, paced = ${paced};
      const applied = []; let last = box().value, on = true;
      const watch = () => { const v = box() ? box().value : ""; if (v !== last) { last = v; applied.push({t: performance.now(), n: v.split(" ").length}); } if (on) requestAnimationFrame(watch); };
      requestAnimationFrame(watch);
      ev({});
      const start = performance.now(), handle = [], due = [];
      let was = box().value, k = 0;
      while (k < words.length) {
        const wait = start + (k + 1) * every - performance.now();
        if (wait > 0) await new Promise(r => setTimeout(r, wait));
        const now = performance.now();
        // every: each partial in turn, however late (WebKit runs queued evaluateJavaScript calls one after another);
        // paced: only the newest partial that is due (the app's pacer merged the ones it held)
        k = paced ? Math.min(words.length, Math.max(k + 1, Math.floor((now - start) / every))) : k + 1;
        const text = words.slice(0, k).join(" ");
        const t0 = performance.now(); ev({was, text}); handle.push(performance.now() - t0);
        for (let j = due.length; j < k; j++) due.push(start + (j + 1) * every);
        was = text;
        if (paced) await new Promise(r => setTimeout(r, 0));   // the completion that lets the next one go
      }
      await new Promise(r => setTimeout(r, 1500));
      const el = box(), inView = el.scrollTop + el.clientHeight >= el.scrollHeight - 2;
      on = false;
      const late = due.map((d, j) => { const a = applied.find(x => x.n >= j + 1); return a ? a.t - d : 99999; });
      const gaps = applied.slice(1).map((a, i) => a.t - applied[i].t);
      return JSON.stringify({handle, late, gaps, inView, final: el.value === words.join(" "), events: handle.length, overflow: el.scrollHeight > el.clientHeight + 2});
    })()`));
    await b.send("Emulation.setCPUThrottlingRate", {rate: 1});
    const q = (a, p) => { const s = [...a].sort((x, y) => x - y); return s.length ? Math.round(s[Math.min(s.length - 1, Math.floor(p * s.length))]) : 0; };
    const f = path.join(out, `dictation-${tag}.png`);
    fs.writeFileSync(f, Buffer.from((await b.send("Page.captureScreenshot", {format: "png"})).data, "base64"));
    console.log(`       ${tag}, ${words} words every ${every} ms, CPU x${cpu}: ${r.events} events sent`);
    console.log(`       page work per event: median ${q(r.handle, 0.5)} ms, p95 ${q(r.handle, 0.95)} ms, max ${q(r.handle, 1)} ms`);
    console.log(`       each word in the box after it was due: median ${q(r.late, 0.5)} ms, p95 ${q(r.late, 0.95)} ms, max ${q(r.late, 1)} ms`);
    console.log(`       longest gap between two updates of the box: ${q(r.gaps, 1)} ms (median ${q(r.gaps, 0.5)} ms)`);
    console.log(`       picture ${f}`);
    say(r.final, "the box ends with every word", r);
    say(!r.overflow || r.inView, `the newest words are in view at the end (the box ${r.overflow ? "overflows" : "fits"})`, {inView: r.inView});
    await b.evalJs(`(() => { try { localStorage.clear(); } catch (e) {} })()`);
  } finally { await b.close(); }
  return failed;
}

// chat and Claude's notes arriving: nothing a finger touches in the chat carries a touch listener the phone must wait on
// before it scrolls (not passive), the touch that starts a drag on a note costs the page no redraw (median of 7, each
// at another point of the board's 1 s tick), and each drag that starts on a note moves the list. Seeds the notes itself.
async function scrollRun(port, out) {
  fs.mkdirSync(out, {recursive: true});
  const b = await launch(); const url = `http://127.0.0.1:${port}/board/`;
  let failed = 0;
  const say = (ok, what, got) => { if (!ok) failed++; console.log(`${ok ? "ok    " : "FAILED"} ${what}${ok ? "" : ": " + JSON.stringify(got)}`); };
  const post = (text, from) => fetch(`http://127.0.0.1:${port}/v1/inbox`, {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify({text, from, app: "chat"})});
  let feeding = true, fed = 0;
  try {
    for (let i = 1; i <= 160; i++) await post(`Drag line ${i}: **Claude** reports with \`code\`, a [link](https://example.org) and\n- a list item\n- another one long enough to wrap on a phone screen`, "terminal");
    await b.send("Emulation.setDeviceMetricsOverride", {width: 390, height: 844, deviceScaleFactor: 1, mobile: true});
    await b.send("Emulation.setTouchEmulationEnabled", {enabled: true, maxTouchPoints: 5});
    await b.send("Page.navigate", {url}); await sleep(600);
    await b.evalJs(`localStorage.clear()`);
    await b.send("Page.reload", {ignoreCache: true}); await sleep(2800);
    await b.evalJs(`(() => { const t = [...document.querySelectorAll(".tabs .tab")].find(x => x.textContent.trim().startsWith("Chat")); if (t) t.click(); })()`); await sleep(1200);
    (async () => { while (feeding) { fed++; await post(`Fresh note ${fed} arrives while he reads.`, "terminal").catch(() => {}); await sleep(400); } })();
    // 1. the listeners: the window, the document, the log and every note in it
    const bad = [];
    for (const [what, expr] of [["window", "window"], ["document", "document"], ["the log", "document.querySelector('.chatlog')"]]) {
      const o = await b.send("Runtime.evaluate", {expression: expr});
      for (const l of (await b.send("DOMDebugger.getEventListeners", {objectId: o.result.objectId})).listeners) if (/^touch(start|move)$/.test(l.type) && !l.passive) bad.push(`${what}: ${l.type}`);
    }
    const n = +(await b.evalJs(`document.querySelectorAll(".chatlog .bubble").length`));
    for (let i = 0; i < n; i++) {
      const o = await b.send("Runtime.evaluate", {expression: `document.querySelectorAll(".chatlog .bubble")[${i}]`});
      const ls = (await b.send("DOMDebugger.getEventListeners", {objectId: o.result.objectId, depth: -1})).listeners;
      for (const l of ls) if (/^touch(start|move)$/.test(l.type) && !l.passive) { bad.push(`note ${i + 1} of ${n}: ${l.type}`); break; }
    }
    say(n > 100 && bad.length === 0, `${n} notes in the log: no touch listener the scroll must wait on (${bad.length} found)`, bad.slice(0, 5));
    // 2. drags that start on one of Claude's notes: the page's answer to the touch, and the list's move
    const costs = [], moves = [];
    for (let k = 0; k < 7; k++) {
      const at = JSON.parse(await b.evalJs(`JSON.stringify((() => { const l = document.querySelector(".chatlog"), r = l.getBoundingClientRect(); let y = r.top + r.height / 2, e = null; for (let d = 0; d < r.height / 3; d += 6) { for (const yy of [y - d, y + d]) { const h = document.elementFromPoint(r.left + 60, yy); if (h && h.closest(".bubble.theirs") && !h.closest("button, a")) { y = yy; e = h; break; } } if (e) break; } return {x: r.left + 60, y, note: !!(e && e.closest(".bubble.theirs")), top: l.scrollTop}; })())`));
      const touch = async (type, y) => { const t0 = performance.now(); await b.send("Input.dispatchTouchEvent", {type, touchPoints: type === "touchEnd" ? [] : [{x: at.x, y}]}); return performance.now() - t0; };
      const c = await touch("touchStart", at.y) + await touch("touchMove", at.y + 12);
      for (let i = 2; i <= 8; i++) { await touch("touchMove", at.y + i * 12); await sleep(16); }
      await touch("touchEnd", 0);
      await sleep(250);
      const top = +(await b.evalJs(`document.querySelector(".chatlog").scrollTop`));
      costs.push(Math.round(c)); moves.push({note: at.note, moved: Math.round(at.top - top)});
      await sleep(150 + k * 110); // the next drag at another point of the 1 s tick
    }
    const median = [...costs].sort((x, y) => x - y)[3];
    console.log(`       touch start + first move on a note, ms: ${costs.join(", ")} (median ${median}); the list moved: ${moves.map(m => m.moved).join(", ")} px`);
    say(median < 25, `the touch that starts a drag on a note costs the page no redraw (median ${median} ms, at most 25)`, costs);
    say(moves.every(m => m.note && m.moved > 40), "every drag that started on one of Claude's notes moved the list", moves);
    // 3. the long press still opens a note's reactions; a drag never does
    feeding = false; await sleep(600);
    const bars = `document.querySelectorAll(".chatlog .react-bar").length`;
    const held = JSON.parse(await b.evalJs(`JSON.stringify((() => { const l = document.querySelector(".chatlog"), r = l.getBoundingClientRect(); let y = r.top + r.height / 2; for (let d = 0; d < r.height / 3; d += 6) { const h = document.elementFromPoint(r.left + 60, y + d); if (h && h.closest(".bubble.theirs") && !h.closest("button, a")) { y += d; break; } } return {x: r.left + 60, y}; })())`));
    const opened0 = +(await b.evalJs(bars));
    await b.send("Input.dispatchTouchEvent", {type: "touchStart", touchPoints: [held]}); await sleep(750);
    await b.send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []}); await sleep(300);
    const opened = +(await b.evalJs(bars));
    say(opened0 === 0 && opened === 1, "a long press on a note opens its reactions", {opened0, opened});
    await b.evalJs(`document.dispatchEvent(new KeyboardEvent("keydown", {key: "Escape", bubbles: true}))`); await sleep(300);
    const closed = +(await b.evalJs(bars));
    await b.send("Input.dispatchTouchEvent", {type: "touchStart", touchPoints: [held]});
    for (let i = 1; i <= 6; i++) { await sleep(100); await b.send("Input.dispatchTouchEvent", {type: "touchMove", touchPoints: [{x: held.x, y: held.y + i * 10}]}); }
    await sleep(300); await b.send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []}); await sleep(300);
    say(+(await b.evalJs(bars)) === closed, "a slow drag on a note does not open its reactions", {closed, after: +(await b.evalJs(bars))});
    // to-do #1290: the follow-ups of #1257's review, notes arriving again
    feeding = true; (async () => { while (feeding) { fed++; await post(`Fresh note ${fed} arrives while he reads.`, "terminal").catch(() => {}); await sleep(400); } })();
    const LOG = `document.querySelector(".chatlog")`;
    const log = async () => JSON.parse(await b.evalJs(`JSON.stringify((() => { const l = ${LOG}; return {top: Math.round(l.scrollTop), d: Math.round(l.scrollHeight - l.scrollTop - l.clientHeight), h: Math.round(l.clientHeight)}; })())`));
    const toEnd = async () => { await b.evalJs(`(() => { const l = ${LOG}; l.scrollTop = l.scrollHeight; })()`); await sleep(500); };
    const drag = async (x, y, steps, dy) => { await b.send("Input.dispatchTouchEvent", {type: "touchStart", touchPoints: [{x, y}]}); for (let i = 1; i <= steps; i++) { await b.send("Input.dispatchTouchEvent", {type: "touchMove", touchPoints: [{x, y: y + i * dy}]}); await sleep(16); } await b.send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []}); };
    // 4. a "Claude asks" card up: the log keeps the room, and a drag that starts on the card moves the log
    await toEnd();
    const q = JSON.parse(await b.evalJs(`JSON.stringify((() => { const c = document.querySelector(".card.question"); if (!c) return null; const t = c.querySelector(".cq-text").getBoundingClientRect(); return {x: Math.round(t.left + 20), y: Math.round(t.top + t.height / 2), inLog: !!c.closest(".chatlog")}; })())`));
    const l4 = await log();
    if (!q) say(false, "a question card is up (seed.mjs posts one)", q);
    else {
      await drag(q.x, q.y, 8, 12); await sleep(300);
      const moved = l4.top - (await log()).top;
      console.log(`       with the card up: the log is ${l4.h} px tall (the card ${q.inLog ? "in" : "outside"} it); a drag on the card moved the log ${moved} px`);
      say(l4.h >= 300, `with a question card up the log keeps the room (${l4.h} px, at least 300)`, l4);
      say(moved > 40, `a drag that starts on the question card moves the log (${moved} px)`, {moved});
    }
    // 5. the New messages pill covers not the box (to-do #2291: it floats over the log's foot, as iMessage's, so a note or
    //    a card's edge may pass under it; its own row moved the log)
    const pillHits = async () => JSON.parse(await b.evalJs(`JSON.stringify((() => { const p = document.querySelector(".new-pill"); if (!p) return null; const r = p.getBoundingClientRect(), lr = ${LOG}.getBoundingClientRect(), hits = []; const over = (a, what) => { const t = Math.max(a.top, lr.top), bt = Math.min(a.bottom, lr.bottom); if (what === "the box" ? r.bottom > a.top + 1 && r.top < a.bottom - 1 : bt > t && r.bottom > t + 1 && r.top < bt - 1 && r.right > a.left && r.left < a.right) hits.push(what); }; over(document.querySelector(".composer").getBoundingClientRect(), "the box"); return hits.filter(Boolean); })())`));
    for (const up of [80, 400]) {
      await toEnd(); await b.evalJs(`(() => { const l = ${LOG}; l.scrollTop = l.scrollHeight - l.clientHeight - ${up}; })()`);
      await sleep(3000);
      const hits = await pillHits();
      if (!hits) console.log("       no pill:", JSON.stringify(await log()));
      say(Array.isArray(hits) && hits.length === 0, `${up} px from the end, notes arriving: the New messages pill shows and covers not the box`, hits);
    }
    // 6. a small pull from the end stays where he left it when notes land (it used to snap back under 40 px)
    for (let k = 0; k < 3; k++) {
      await toEnd();
      const r = JSON.parse(await b.evalJs(`JSON.stringify((() => { const r = ${LOG}.getBoundingClientRect(); return {x: Math.round(r.left + 60), y: Math.round(r.top + r.height / 3)}; })())`));
      await drag(r.x, r.y, 6, 4 + k * 2); await sleep(300);
      const a = await log(); await sleep(2000); const z = await log();
      say(a.d > 2 && Math.abs(z.top - a.top) <= 2, `a ${a.d} px pull from the end stays put while notes land (top ${a.top} then ${z.top})`, {a, z});
    }
    // 7. a long press opens the reactions and the bar is still there, in view, after the lift while notes land
    await b.evalJs(`document.addEventListener("touchstart", e => { window.__hit = e.target; }, {capture: true, passive: true})`);
    let gone = 0; const tries = 10;
    for (let k = 0; k < tries; k++) {
      if (k % 2 === 0) await toEnd(); else { await toEnd(); await b.evalJs(`(() => { const l = ${LOG}; l.scrollTop -= 500; })()`); await sleep(300); }
      const at = JSON.parse(await b.evalJs(`JSON.stringify((() => { const l = ${LOG}, r = l.getBoundingClientRect(); for (let y = r.bottom - 30; y > r.top + 20; y -= 6) { const h = document.elementFromPoint(r.left + 60, y); if (h && h.closest(".bubble.theirs") && !h.closest("button, a")) { const n = h.closest(".bubble.theirs"); window.__probe = {n, top: n.getBoundingClientRect().top}; return {x: Math.round(r.left + 60), y: Math.round(y), id: n.getAttribute("data-press")}; } } return null; })())`));
      if (!at) { gone++; console.log(`       press ${k + 1}: no note of Claude's found to press`, JSON.stringify(await log())); continue; }
      await b.send("Input.dispatchTouchEvent", {type: "touchStart", touchPoints: [{x: at.x, y: at.y}]});
      // a note that landed between the pick and the touch can move the log (it follows the end): the finger then came
      // down off that note, so lift and press again where it is now (at most 3 times)
      for (let again = 0; again < 3 && !(await b.evalJs(`(() => { const t = window.__hit; return !!(t && t.closest && t.closest('[data-press="${at.id}"]')); })()`)); again++) {
        await b.send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []}); await sleep(300);
        const y = await b.evalJs(`(() => { const n = document.querySelector('[data-press="${at.id}"]'), r = n.getBoundingClientRect(); for (let y = r.top + 4; y < r.bottom - 4; y += 4) { const h = document.elementFromPoint(${at.x}, y); if (h && h.closest('[data-press="${at.id}"]') && !h.closest("button, a")) return Math.round(y); } return Math.round(r.top + 8); })()`);
        console.log(`       press ${k + 1}: the log moved before the finger came down; pressed again`);
        await b.send("Input.dispatchTouchEvent", {type: "touchStart", touchPoints: [{x: at.x, y}]});
      }
      await sleep(500);
      let held = 0; // he holds until the bar shows (on a busy page the press takes longer: Utils.Dom.watchLongPress), at most 2.5 s
      for (let w = 0; w < 20 && !held; w++) { await sleep(100); held = +(await b.evalJs(`document.querySelectorAll("#react-bar-${at.id}").length`)); }
      await b.send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []}); await sleep(1500);
      const seen = JSON.parse(await b.evalJs(`JSON.stringify((() => { const bar = document.getElementById("react-bar-${at.id}"); if (!bar) return "no bar"; const r = bar.getBoundingClientRect(), lr = ${LOG}.getBoundingClientRect(); return r.bottom > lr.top + 4 && r.top < lr.bottom - 4 ? "ok" : "out of view"; })())`));
      if (seen !== "ok") { gone++; console.log(`       press ${k + 1} (${k % 2 ? "scrolled up" : "at the end"}): ${seen} (${held ? "open" : "not open"} before the lift; the pressed note ${await b.evalJs(`(() => { const p = window.__probe; return (p.n.isConnected ? "still drawn" : "drawn again") + ", moved " + Math.round(p.n.getBoundingClientRect().top - p.top) + " px"; })()`)})`); }
      await b.evalJs(`document.dispatchEvent(new KeyboardEvent("keydown", {key: "Escape", bubbles: true}))`); await sleep(200);
    }
    say(gone === 0, `after a long press and the lift, notes landing, the reactions bar stays open and in view (${tries - gone} of ${tries})`, {gone});
    // 8. the cost of the board's 1 s redraw (to-do #1338: at 340 notes, then at 520; no notes arriving). Two measures:
    // the browser's long tasks (over 50 ms) in 6 s, and the main thread's busy time in each of 7 one-second windows
    // (Performance.getMetrics TaskDuration: script, style and layout), each window holding one tick.
    const bubbles = async () => +(await b.evalJs(`document.querySelectorAll(".chatlog .bubble").length`));
    const topUp = async want => { feeding = false; await sleep(600); let n = await bubbles(); for (let i = 0; n < want && i < want; i++) { await post(`Top-up note ${i + 1}: **more** words with \`code\` and a [link](https://example.org)\n- a list item`, "terminal"); if (i % 20 === 19) { await sleep(1500); n = await bubbles(); } } for (let w = 0; w < 30 && (await bubbles()) < want; w++) await sleep(500); await sleep(1500); return bubbles(); };
    const redraw = async () => {
      await b.send("Performance.enable");
      const lt = JSON.parse(await b.evalJs(`new Promise(res => { const d = []; const o = new PerformanceObserver(l => l.getEntries().forEach(e => d.push(Math.round(e.duration)))); o.observe({type: "longtask"}); setTimeout(() => { o.disconnect(); res(JSON.stringify(d)); }, 6000); })`)).sort((x, y) => x - y);
      const busy = async () => Object.fromEntries((await b.send("Performance.getMetrics")).metrics.map(m => [m.name, m.value]));
      let prev = await busy(); const win = [];
      for (let i = 0; i < 7; i++) { await sleep(1000); const m = await busy(); win.push(Math.round((m.TaskDuration - prev.TaskDuration) * 1000)); prev = m; }
      const ws = [...win].sort((x, y) => x - y);
      return {lt, win, median: ws[3], worst: ws[6]};
    };
    for (const want of [340, 520]) {
      const n = await topUp(want);
      if (want === 520) await toEnd();
      const r = await redraw();
      console.log(`       the 1 s redraw with ${n} notes: ${r.lt.length} long tasks in 6 s (median ${r.lt.length ? r.lt[r.lt.length >> 1] : 0} ms, longest ${r.lt.length ? r.lt[r.lt.length - 1] : 0} ms); main thread busy per second: ${r.win.join(", ")} ms (median ${r.median}, worst ${r.worst})`);
      say(n >= want - 5, `${want} notes in the log (${n})`, n);
      say(r.median < 16, `with ${n} notes the 1 s redraw costs under 16 ms (median ${r.median} ms a second, worst ${r.worst})`, r.win);
      if (want === 520) {
        // 9. to-do #1338: a long press with 500+ notes opens the bar in the normal press time (500 ms), idle and with notes landing
        await b.evalJs(`(() => { window.__lp = {t0: 0, t1: 0}; document.addEventListener("touchstart", () => { __lp.t0 = performance.now(); __lp.t1 = 0; }, true); new MutationObserver(() => { if (__lp.t0 && !__lp.t1 && document.querySelector(".chatlog .react-bar")) __lp.t1 = performance.now(); }).observe(document.querySelector(".chatlog"), {childList: true, subtree: true}); })()`);
        for (const busyPage of [false, true]) {
          if (busyPage) { feeding = true; (async () => { while (feeding) { fed++; await post(`Fresh note ${fed} arrives while he reads.`, "terminal").catch(() => {}); await sleep(400); } })(); }
          const ts = [];
          for (let k = 0; k < 5; k++) {
            await toEnd(); await sleep(150 + k * 170);
            const at = JSON.parse(await b.evalJs(`JSON.stringify((() => { const l = ${LOG}, r = l.getBoundingClientRect(); for (let y = r.bottom - 30; y > r.top + 20; y -= 6) { const h = document.elementFromPoint(r.left + 60, y); if (h && h.closest(".bubble.theirs") && !h.closest("button, a")) return {x: Math.round(r.left + 60), y: Math.round(y)}; } return null; })())`));
            if (!at) { ts.push(9999); continue; }
            await b.send("Input.dispatchTouchEvent", {type: "touchStart", touchPoints: [at]});
            for (let w = 0; w < 25 && !(await b.evalJs("__lp.t1")); w++) await sleep(100);
            await b.send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []}); await sleep(400);
            const lp = JSON.parse(await b.evalJs("JSON.stringify(__lp)"));
            ts.push(lp.t1 ? Math.round(lp.t1 - lp.t0) : 9999);
            await b.evalJs(`document.dispatchEvent(new KeyboardEvent("keydown", {key: "Escape", bubbles: true}))`); await sleep(300);
          }
          feeding = false;
          const med = [...ts].sort((x, y) => x - y)[2];
          console.log(`       long press to the bar with ${await bubbles()} notes${busyPage ? ", notes landing" : ""}: ${ts.join(", ")} ms (median ${med})`);
          say(med <= 700, `with 500+ notes${busyPage ? " and notes landing" : ""} a long press opens the bar in the normal press time (median ${med} ms, at most 700)`, ts);
        }
      }
    }
    // 10. to-do #1338: Huge text with the card up, at the end: the newest note shows above the card, and the log stays at its end
    feeding = false; await sleep(800);
    const setSize = async k => { await b.evalJs(`document.querySelector('[data-testid="board.settingsBtn"]').click()`); await sleep(500); await b.evalJs(`document.querySelector('[data-testid="board.textSize.${k}"]').click()`); await sleep(300); await b.evalJs(`document.querySelector('[data-testid="board.settingsClose"]').click()`); await sleep(1500); };
    const view = async () => JSON.parse(await b.evalJs(`JSON.stringify((() => { const l = ${LOG}, lr = l.getBoundingClientRect(), ns = [...l.querySelectorAll(".chatlog-notes > .bubble")], last = ns[ns.length - 1], c = l.querySelector(".cards"); const r = last.getBoundingClientRect(); return {d: Math.round(l.scrollHeight - l.scrollTop - l.clientHeight), h: Math.round(l.clientHeight), card: c ? Math.round(c.getBoundingClientRect().height) : 0, cut: !!c && c.scrollHeight > c.clientHeight + 1, more: !!c && c.dataset.more === "1", lastShown: Math.round(Math.min(r.bottom, lr.bottom) - Math.max(r.top, lr.top)), pill: !!document.querySelector(".new-pill")}; })())`));
    await toEnd();
    const v0 = await view();
    await setSize("huge");
    const v1 = await view();
    console.log(`       Default at the end: ${JSON.stringify(v0)}; after Huge: ${JSON.stringify(v1)}`);
    say(v1.d <= 2 || v1.pill, `switching to Huge at the end keeps the log at its end or shows the pill (${v1.d} px from the end, pill ${v1.pill})`, v1);
    await toEnd(); const v2 = await view();
    say(v2.card > 0 && v2.lastShown >= 30, `at Huge with the card up (${v2.card} px, log ${v2.h} px) the newest note shows at the end (${v2.lastShown} px of it)`, v2);
    say(!v2.cut || v2.more, `a cut card says "More below" (cut ${v2.cut}, the line ${v2.more})`, v2);
    if (v2.cut) {
      // UI review: the cut card scrolls (a drag on it, and by script), and a tap on "More below" scrolls it, never answers
      const cs = `document.querySelector(".chatlog > .cards")`;
      const qt = JSON.parse(await b.evalJs(`JSON.stringify((() => { const r = ${cs}.querySelector(".cq-text").getBoundingClientRect(); return {x: Math.round(r.left + 20), y: Math.round(r.top + r.height / 2)}; })())`));
      await drag(qt.x, qt.y, 8, -12); await sleep(400);
      const dragged = +(await b.evalJs(`${cs}.scrollTop`));
      say(dragged > 40, `a drag up on the cut card scrolls it (${dragged} px)`, dragged);
      await b.evalJs(`${cs}.scrollTop = 0`); await sleep(300);
      const hint = JSON.parse(await b.evalJs(`JSON.stringify((() => { const r = ${cs}.getBoundingClientRect(); return {x: Math.round(r.left + r.width / 2), y: Math.round(r.bottom - 12)}; })())`));
      const asked = await b.evalJs(`document.querySelectorAll(".card.question").length`);
      await b.send("Input.dispatchTouchEvent", {type: "touchStart", touchPoints: [hint]}); await sleep(60); await b.send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []}); await sleep(900);
      const after = JSON.parse(await b.evalJs(`JSON.stringify({top: ${cs} ? ${cs}.scrollTop : -1, cards: document.querySelectorAll(".card.question").length, busy: !!document.querySelector(".card.question .option[disabled]")})`));
      say(after.cards === asked && !after.busy && after.top > 40, `a tap on "More below" scrolls the card (${after.top} px) and answers nothing`, after);
      await b.evalJs(`${cs}.scrollTop = 0`); await toEnd();
    }
    fs.writeFileSync(path.join(out, "scroll-390-huge.png"), Buffer.from((await b.send("Page.captureScreenshot", {format: "png"})).data, "base64"));
    await setSize("default");
    const v3 = await view();
    say(v3.d <= 2 || v3.pill, `back to Default at the end: at its end or the pill (${v3.d} px)`, v3);
    say(!v3.cut, `at Default on this phone the card is whole (${v3.card} px in a ${v3.h} px log)`, v3);
    // UI review: a reactions bar open on the last note, then Huge, then the bar closed: back at the end (or the pill)
    await toEnd();
    await b.evalJs(`(() => { const ns = [...${LOG}.querySelectorAll(".chatlog-notes > .bubble.theirs")]; ns[ns.length - 1].querySelector(".react-btn").click(); })()`); await sleep(400);
    await setSize("huge");
    await b.evalJs(`document.dispatchEvent(new KeyboardEvent("keydown", {key: "Escape", bubbles: true}))`); await sleep(400);
    const v4 = await view();
    say(v4.d <= 2 || v4.pill, `a bar open at the end, Huge, the bar closed: at the end or the pill within 0.4 s (${v4.d} px, pill ${v4.pill})`, v4);
    await setSize("default");
    fs.writeFileSync(path.join(out, "scroll-390.png"), Buffer.from((await b.send("Page.captureScreenshot", {format: "png"})).data, "base64"));
    console.log(`       picture ${path.join(out, "scroll-390.png")}`);
  } finally { feeding = false; await b.close(); }
  return failed;
}

// To-do #2005: Chat on a phone (390 px, touch) with seed.mjs's rows: the "Claude asks" card folded under 160 px with the
// newest message and its tick in view above it after Send; a tap on an option leaves an "Answered:" line; Send with an
// empty box says why; Claude's state once in the header; a reply quote of a --ask note is the question; an option of a
// note question tapped with the network off waits in the queue and goes once when it is back.
// To-do #2010: the browser `b` (on the page bridge `port`'s board) pairs with the Mac bridge `mac` through the relay,
// as he does: Settings > Connection > Add profile, the Mac's pairing text, no address; the code it shows goes to the
// Mac's stand-in dialog (relay-dev.mjs codeFile), then Use. The page then reloads as /board/?link=<relay>, and every
// board call is a sealed rpc through the relay. Answers the page's address. Throws when a step does not come.
export async function pairRelay(b, port, mac, {width = 390, height = 844} = {}) {
  const {pairText, codeFile} = await import("./relay-dev.mjs");
  const js = async e => JSON.parse(await b.evalJs(`JSON.stringify(${e})`));
  const wait = async (what, e, ms = 15000) => { const end = Date.now() + ms; for (;;) { const v = await js(e); if (v) return v; if (Date.now() > end) throw new Error("pairRelay: no " + what); await sleep(200); } };
  const click = sel => b.evalJs(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (e) e.click(); return !!e; })()`);
  const type = (sel, text) => b.evalJs(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.focus(); document.execCommand("insertText", false, ${JSON.stringify(text)}); })()`);
  try { fs.rmSync(codeFile(mac), {force: true}); } catch {}
  await b.send("Emulation.setDeviceMetricsOverride", {width, height, deviceScaleFactor: 2, mobile: true});
  await b.send("Page.navigate", {url: `http://127.0.0.1:${port}/board/`}); await sleep(2500);
  await click("#settings-btn"); await sleep(500);
  await click('[data-testid="board.settingsTab.connection"]'); await sleep(500);
  await wait("Add profile", `!!document.querySelector('[data-testid="board.profileAdd"]')`);
  await click('[data-testid="board.profileAdd"]'); await sleep(500);
  await type("#profileName", "Relay Mac");
  await type("#profilePairing", await pairText(mac)); await sleep(300);
  await click('[data-testid="board.profileSave"]');
  const code = await wait("pairing code", `(() => { const m = /[0-9A-F]{4}-[0-9A-F]{4}/.exec((document.querySelector('[data-testid="board.pairCodeBox"]') || {}).textContent || ""); return m ? m[0] : ""; })()`);
  fs.writeFileSync(codeFile(mac), code);
  await wait("paired profile", `!!document.querySelector('[data-testid="board.profileUse"]')`, 30000);
  await click('[data-testid="board.profileUse"]');
  await sleep(3000); // Use reloads the page on that profile
  await wait("the page on the relay", `/\\?link=/.test(location.search) && ((document.querySelector('[data-testid="board.connWord"]') || {}).textContent || "") === "Relay"`, 30000);
  await b.evalJs(`(() => { if (location.hash) location.hash = ""; })()`);
  await click("#settings-close");
  await sleep(4000); // the first rounds through the relay
  return js("location.href");
}

// To-do #2010: with `mac` (relay-dev.mjs's Mac bridge), `port` is the page bridge and the browser first pairs with the
// Mac through the relay (pairRelay): every check below then runs over the relay, as his iPhone away from home does.
async function phoneCardsRun(port, out, mac = 0) {
  fs.mkdirSync(out, {recursive: true});
  const b = await launch(); const url = `http://127.0.0.1:${port}/board/`;
  let failed = 0;
  const say = (ok, what, got) => { if (!ok) failed++; console.log(`${ok ? "ok    " : "FAILED"} ${what}${ok ? "" : ": " + JSON.stringify(got)}`); };
  const shot = async name => { const r = await b.send("Page.captureScreenshot", {format: "png"}); fs.writeFileSync(path.join(out, name), Buffer.from(r.data, "base64")); };
  const js = async e => JSON.parse(await b.evalJs(`JSON.stringify(${e})`));
  const tap = async sel => { const at = await js(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; e.scrollIntoView({block: "nearest"}); const r = e.getBoundingClientRect(); return {x: r.left + r.width / 2, y: r.top + r.height / 2}; })()`); if (!at) return false; await b.send("Input.dispatchTouchEvent", {type: "touchStart", touchPoints: [at]}); await b.send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []}); await sleep(150); return true; };
  const sendText = async t => { await b.evalJs(`(() => { const x = document.querySelector("#composer"); x.focus(); document.execCommand("insertText", false, ${JSON.stringify(t)}); })()`); await sleep(200); await tap('[data-testid="ai.chat.send"]'); };
  try {
    await b.send("Emulation.setDeviceMetricsOverride", {width: 390, height: 844, deviceScaleFactor: 2, mobile: true});
    await b.send("Emulation.setTouchEmulationEnabled", {enabled: true, maxTouchPoints: 5});
    if (mac) {
      const at = await pairRelay(b, port, mac);
      say(/\?link=/.test(at), `paired with the Mac bridge (${mac}) through the relay; the chip says Relay (${at})`, at);
      await sleep(1500);
    } else {
      await b.send("Page.navigate", {url}); await sleep(600);
      await b.evalJs(`localStorage.clear()`);
      await b.send("Page.reload", {ignoreCache: true}); await sleep(2800);
    }
    await tap(".tabs .tab-chat"); await sleep(mac ? 4000 : 1200);
    // 1. the card is folded: one line of question and its options, under 160 px
    const card = await js(`(() => { const c = document.querySelector(".card.question"); if (!c) return null; const r = c.getBoundingClientRect(); return {h: Math.round(r.height), fold: c.classList.contains("fold"), opts: c.querySelectorAll(".option").length}; })()`);
    say(card && card.fold && card.h < 160, `the Claude-asks card is folded on a phone (${card && card.h} px, under 160)`, card);
    await shot("1-card-folded.png");
    // #2010: the wordmark whole at 390; each star a 44 px box; no notifications chip under the message box
    const word = await js(`(() => { const g = document.querySelector(".brand .gold"); return {text: g.textContent, whole: g.scrollWidth <= g.clientWidth + 1, w: g.clientWidth, need: g.scrollWidth}; })()`);
    say(word.whole, `the wordmark "${word.text}" is whole at 390 (${word.w} of ${word.need} px)`, word);
    const stars = await js(`[...document.querySelectorAll(".chatlog .bubble .star-btn")].map(s => { const r = s.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; })`);
    say(stars.length > 0 && stars.every(([w, h]) => w >= 44 && h >= 44), `every star is at least 44 x 44 px (${stars.length}, the first ${JSON.stringify(stars[0])})`, stars.slice(0, 4));
    const notify = await js(`(() => { const c = document.querySelector("body > .nr-notify"); return c ? getComputedStyle(c).display : "none"; })()`);
    say(notify === "none", `no notifications chip under the message box on a phone (${notify})`, notify);
    // #2010: one tap on the connection chip says what its word means
    await tap('[data-testid="board.conn"]'); await sleep(500);
    const pop = await js(`(() => { const p = document.querySelector('[data-testid="board.connPopover"]'); if (!p) return null; const r = p.getBoundingClientRect(); return {word: p.querySelector(".conn-pop-word").textContent, text: p.querySelector(".conn-pop-text").textContent, onScreen: r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight}; })()`);
    const want = mac ? /through the relay/ : /straight to the bridge/;
    say(pop && pop.onScreen && pop.word === (mac ? "Relay" : "Direct") && want.test(pop.text), `a tap on the connection chip says what "${pop && pop.word}" means (${pop && pop.text.slice(0, 60)}…)`, pop);
    await shot("1b-connection.png");
    await tap('[data-testid="board.connBackdrop"]'); await sleep(300);
    const shut = await js(`!document.querySelector('[data-testid="board.connPopover"]')`);
    say(shut, "a tap outside closes it", shut);
    // 2. Send: the newest message and its tick are in view, above the card
    await b.evalJs(`(() => { const t = document.querySelector("#composer"); t.focus(); document.execCommand("insertText", false, "Is the Piano build signed yet?"); })()`); await sleep(200);
    await tap('[data-testid="ai.chat.send"]'); await sleep(2500);
    const seen = await js(`(() => { const l = document.querySelector(".chatlog").getBoundingClientRect(); const bs = [...document.querySelectorAll(".chatlog .bubble.mine")]; const m = bs[bs.length - 1]; if (!m) return null; const r = m.getBoundingClientRect(); const t = m.querySelector(".tick, .pending-line"); const tr = t && t.getBoundingClientRect(); return {text: m.textContent.slice(0, 40), inView: r.top >= l.top - 1 && r.bottom <= l.bottom + 1, tick: !!tr && tr.top >= l.top && tr.bottom <= l.bottom}; })()`);
    say(seen && seen.inView && seen.tick && /Piano build signed/.test(seen.text), "after Send his newest message and its tick are in view above the card", seen);
    await shot("2-after-send.png");
    // 2b. the keyboard up (the page 508 px tall): the card is its head line only; the newest message still shows (on this
    // Claude-off bridge that is the bridge's "Claude isn't running" answer to his message)
    await b.send("Emulation.setDeviceMetricsOverride", {width: 390, height: 508, deviceScaleFactor: 2, mobile: true}); await sleep(800);
    await b.evalJs(`(() => { const l = document.querySelector(".chatlog"); l.scrollTop = l.scrollHeight; })()`); await sleep(500);
    const short = await js(`(() => { const l = document.querySelector(".chatlog").getBoundingClientRect(); const c = document.querySelector(".card.question").getBoundingClientRect(); const bs = [...document.querySelectorAll(".chatlog .bubble")]; const t = bs[bs.length - 1].getBoundingClientRect(); return {log: Math.round(l.height), card: Math.round(c.height), newest: t.bottom > l.top + 30 && t.bottom <= l.bottom + 1}; })()`);
    say(short.card < 70 && short.newest, `keyboard up (log ${short.log} px): the card is one line (${short.card} px) and the newest message shows above it`, short);
    await shot("2b-keyboard-up.png");
    // #2010: typing (the box has focus): the Project row and All / Starred step aside; two more messages while Claude is
    // off leave ONE "isn't running" note naming all three, and his newest message shows over the card
    await sendText("And the iPad one?"); await sleep(2500);
    await sendText("Tell me when both are up."); await sleep(3000);
    const focusKept = await js(`document.activeElement ? document.activeElement.id : ""`);
    say(focusKept === "composer", `review round 1: Send leaves the focus (and a phone's keyboard) in the box (${focusKept})`, focusKept);
    await b.evalJs(`(() => { document.querySelector("#composer").focus(); const l = document.querySelector(".chatlog"); l.scrollTop = l.scrollHeight; })()`); await sleep(600);
    const typing = await js(`(() => { const l = document.querySelector(".chatlog").getBoundingClientRect(); const shown = s => { const e = document.querySelector(s); return !!e && getComputedStyle(e).display !== "none" && e.getBoundingClientRect().height > 0; }; const acks = [...document.querySelectorAll(".chatlog .bubble.theirs")].filter(x => /(is|are) saved and Claude/.test(x.textContent)); const ms = [...document.querySelectorAll(".chatlog .bubble.mine")]; const m = ms[ms.length - 1].getBoundingClientRect(); return {log: Math.round(l.height), project: shown(".tabs .proj-pick"), allStarred: shown(".pane.p-chat .lane-head"), acks: acks.length, ack: acks.length ? acks[acks.length - 1].querySelector("p, .md, div").textContent.slice(0, 120) : "", mineSeen: m.bottom > l.top + 20 && m.top < l.bottom, focus: document.activeElement && document.activeElement.id}; })()`);
    say(!typing.project && !typing.allStarred, `typing with the keyboard up: no Project row, no All / Starred bar (log ${typing.log} px)`, typing);
    say(typing.acks === 1 && /#\d+, #\d+ and #\d+ are saved/.test(typing.ack), `three messages while Claude is off: one note names them all (${typing.ack})`, typing);
    say(typing.mineSeen, "his newest message still shows with the keyboard up", typing);
    await shot("2d-typing-collapsed.png");
    await b.evalJs(`document.activeElement && document.activeElement.blur()`); await sleep(400);
    const back = await js(`(() => { const e = document.querySelector(".pane.p-chat .lane-head"); return !!e && getComputedStyle(e).display !== "none"; })()`);
    say(back, "the box let go: All / Starred is back", back);
    // 2c. Show all there opens the card from its top: the question first
    await tap('.card.question .card-fold'); await sleep(700);
    const top = await js(`(() => { const l = document.querySelector(".chatlog").getBoundingClientRect(); const q = document.querySelector(".card.question .cq-text").getBoundingClientRect(); return {q: Math.round(q.top), log: Math.round(l.top), seen: q.top >= l.top - 1 && q.bottom <= l.bottom + 1}; })()`);
    say(top.seen, "keyboard up, Show all opens the card from its top (its question in view)", top);
    await shot("2c-keyboard-up-open.png");
    await tap('.card.question .card-fold'); await sleep(300);
    await b.send("Emulation.setDeviceMetricsOverride", {width: 390, height: 844, deviceScaleFactor: 2, mobile: true}); await sleep(800);
    // 3. "Show all" opens the card whole; a tap on an option answers it and leaves a line
    await tap('.card.question .card-fold'); await sleep(300);
    const open = await js(`(() => { const c = document.querySelector(".card.question"); return c && !c.classList.contains("fold") && !!c.querySelector(".opt-desc") && getComputedStyle(c.querySelector(".opt-desc")).display !== "none"; })()`);
    say(open, "Show all opens the card whole (the options' descriptions show)", open);
    await shot("3-card-open.png");
    await tap('.card.question .option'); await sleep(2500);
    const trace = await js(`(() => { const t = [...document.querySelectorAll(".chatlog .sep.trace")].pop(); return {cards: document.querySelectorAll(".card.question").length, line: t ? t.textContent : null}; })()`);
    say(trace.cards === 0 && /^Answered: Moon/.test(trace.line || ""), `an answered card leaves "Answered: Moon" in the log (${trace.line})`, trace);
    await shot("4-answered.png");
    // #2010: the line is kept on this device and is there again after a reload
    const kept = await js(`localStorage.getItem("board.cardTraces") || ""`);
    await b.send("Page.reload", {ignoreCache: false}); await sleep(mac ? 7000 : 3500);
    await tap(".tabs .tab-chat"); await sleep(800);
    const again = await js(`(() => { const t = [...document.querySelectorAll(".chatlog .sep.trace")].map(x => x.textContent).filter(x => /^Answered: Moon/.test(x)); return t.length; })()`);
    say(/Answered: Moon/.test(kept) && again === 1, `after a reload "Answered: Moon" is still in the log, once (kept: ${/Moon/.test(kept)}, lines: ${again})`, {kept: kept.slice(0, 120), again});
    // 4. Send with an empty box says why
    await tap('[data-testid="ai.chat.send"]'); await sleep(1200);
    const why = await js(`(() => { const n = document.querySelector('[data-testid="ai.chat.sendNote"]'); return n ? n.textContent : null; })()`);
    say(/^Nothing to send yet/.test(why || ""), `Send with an empty box says why (${why})`, why);
    await shot("5-empty-send.png");
    // 5. the header says Claude's state once
    const header = await js(`(document.querySelector("header.top").innerText.match(/not running/g) || []).length`);
    say(header <= 1, `"not running" is in the header at most once (${header})`, header);
    // 6. a reply quote of the --ask note is the question
    await b.evalJs(`(() => { const n = [...document.querySelectorAll(".bubble.theirs")].find(x => x.querySelector(".note-qs")); n && n.scrollIntoView({block: "center"}); })()`); await sleep(300);
    const replied = await js(`(() => { const n = [...document.querySelectorAll(".bubble.theirs")].find(x => x.querySelector(".note-qs")); const r = n && n.querySelector(".reply-btn"); if (!r) return null; r.click(); return true; })()`); await sleep(400);
    const chip = await js(`(() => { const a = document.querySelector('[data-testid="ai.chat.about"] .about-text'); return a ? a.textContent : null; })()`);
    say(replied && chip && !/QUESTION|Options:/.test(chip) && /^Replying to Claude: /.test(chip) && !/: [^:]*: /.test(chip.slice(0, 30)), `a reply quote of a question note is the question, one colon after who (${chip})`, chip);
    await shot("6-reply-quote.png");
    await tap('[data-testid="ai.chat.about.clear"]');
    // 7. offline: a tap on a note question's option waits in the queue; back online it goes once
    await b.send("Network.enable");
    await b.send("Network.emulateNetworkConditions", {offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1});
    await sleep(500);
    const optSel = '.note-q:not(.settled) .note-q-options .option';
    const optText = await js(`(() => { const o = document.querySelector(${JSON.stringify(optSel)}); return o ? o.querySelector(".opt-label").textContent : null; })()`);
    await tap(optSel); await sleep(1500);
    await tap(optSel); await sleep(500); // a second tap: nothing (no buttons while it waits)
    const waiting = await js(`(() => { const q = [...document.querySelectorAll(".note-q")].find(x => /Waiting to send/.test(x.textContent)); const p = document.querySelectorAll(".bubble.pending").length; return {card: !!q, pending: p, error: !!document.querySelector(".note-q .send-error")}; })()`);
    say(waiting.card && waiting.pending === 1 && !waiting.error, "offline, a tapped option waits in the queue: the card says so, one pending bubble, no Not sent", waiting);
    await b.evalJs(`(() => { const p = document.querySelector(".bubble.pending"); p && p.scrollIntoView({block: "end"}); })()`); await sleep(300);
    await shot("7-offline-queued.png");
    await b.send("Network.emulateNetworkConditions", {offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1});
    await sleep(14000);
    const after = await js(`(() => ({pending: document.querySelectorAll(".bubble.pending").length, sent: [...document.querySelectorAll(".chatlog .bubble.mine .text")].filter(t => t.textContent.trim() === ${JSON.stringify(optText)}).length}))()`);
    say(after.pending === 0 && after.sent === 1, `back online the answer went once (${after.sent} message "${optText}", ${after.pending} pending)`, after);
    await shot("8-online-sent.png");
    // #2010: the notifications switch lives in Settings > General (the chip, or why this browser has none)
    await tap("#settings-btn"); await sleep(500);
    await tap('[data-testid="board.settingsTab.general"]'); await sleep(500);
    const slot = await js(`(() => { const s = document.querySelector("#nr-notify-slot"); if (!s) return null; s.scrollIntoView({block: "center"}); const c = s.querySelector(".nr-notify"); return {chip: c ? c.textContent : "", empty: getComputedStyle(s, "::after").content}; })()`);
    say(!!slot && (slot.chip !== "" || /cannot show/.test(slot.empty)), `Settings > General holds the switch (${slot && (slot.chip || "none in this browser")})`, slot);
    await shot("9-settings-notify.png");
  } finally { await b.close(); }
  return failed;
}

// To-dos #1957 and #2015 (the Fable reviews of PR #411 and PR #422): the board on a phone (390 px, touch), over the
// relay when `mac` is given (relay-dev.mjs), as his iPhone away from home. Work: Stop, Resume and Reply 44 px tall and
// inside the card (no floating "↩" over its corner), the opener with Details 44 px tall, the Show chips on with a mark
// and a fill; the header's open notices close on a tap outside; Chat: a "#n" in the away note goes to his message, the
// tapbacks are named in words, a tapped chip is not left drawn hovered, a long paste leaves the caret's end in view;
// Settings: blocked notifications say why in words. Exit 1 on a failure.
async function phoneNitsRun(port, out, mac = 0) {
  fs.mkdirSync(out, {recursive: true});
  const b = await launch(); const url = `http://127.0.0.1:${port}/board/`;
  let failed = 0;
  const say = (ok, what, got) => { if (!ok) failed++; console.log(`${ok ? "ok    " : "FAILED"} ${what}${ok ? "" : ": " + JSON.stringify(got)}`); };
  const shot = async name => { const f = path.join(out, name); fs.writeFileSync(f, Buffer.from((await b.send("Page.captureScreenshot", {format: "png"})).data, "base64")); console.log(`       picture ${f}`); };
  const js = async e => JSON.parse(await b.evalJs(`JSON.stringify(${e})`));
  const tap = async sel => { const at = await js(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; e.scrollIntoView({block: "center"}); const r = e.getBoundingClientRect(); return {x: r.left + r.width / 2, y: r.top + r.height / 2}; })()`); if (!at) return false; await b.send("Input.dispatchTouchEvent", {type: "touchStart", touchPoints: [at]}); await b.send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []}); await sleep(200); return true; };
  try {
    await b.send("Emulation.setDeviceMetricsOverride", {width: 390, height: 844, deviceScaleFactor: 2, mobile: true});
    await b.send("Emulation.setTouchEmulationEnabled", {enabled: true, maxTouchPoints: 5});
    if (mac) { const at = await pairRelay(b, port, mac); say(/\?link=/.test(at), `paired with the Mac bridge (${mac}) through the relay (${at})`, at); await sleep(1500); }
    else { await b.send("Page.navigate", {url}); await sleep(600); await b.evalJs(`localStorage.clear()`); await b.send("Page.reload", {ignoreCache: true}); await sleep(2800); }
    // 1. Work: the agent rows' buttons and opener under a finger
    await tap(".tabs .tab-agents"); await sleep(mac ? 3000 : 1200);
    const work = await js(`(() => {
      const vis = e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).display !== "none" && getComputedStyle(e).visibility !== "hidden"; };
      const rows = [...document.querySelectorAll(".pane.p-agents .row.agent:not(.watcher-row)")].filter(vis);
      const btns = rows.flatMap(r => [...r.querySelectorAll(".row-side button.chip")].filter(vis).map(x => ({t: x.textContent.trim(), h: Math.round(x.getBoundingClientRect().height), inside: (() => { const a = x.getBoundingClientRect(), c = r.getBoundingClientRect(); return a.left >= c.left && a.right <= c.right && a.top >= c.top && a.bottom <= c.bottom; })()})));
      const heads = rows.map(r => Math.round(r.querySelector(".row-head > .row-btn").getBoundingClientRect().height));
      const floating = rows.filter(r => { const a = r.querySelector(".row-head > .row-act"); return a && vis(a); }).length;
      const replies = rows.filter(r => [...r.querySelectorAll(".side-reply")].some(vis)).length;
      return {rows: rows.length, btns, heads, floating, replies, coarse: matchMedia("(pointer: coarse)").matches};
    })()`);
    say(work.rows > 0 && work.btns.filter(x => /^(Stop|Resume)$/.test(x.t)).length >= 2 && work.btns.every(x => x.h >= 44), `Work at 390 touch: Stop, Resume, Ask Claude and Reply on ${work.rows} agent rows are 44 px tall (${work.btns.map(x => x.t + " " + x.h).join(", ")})`, work);
    say(work.heads.every(h => h >= 44), `each agent row's opener (title, model, Details) is 44 px tall (${work.heads.join(", ")})`, work.heads);
    say(work.floating === 0 && work.replies === work.rows && work.btns.every(x => x.inside), `no "↩" floats over a card's corner: each row has a Reply with its word, inside the card (${work.replies} of ${work.rows})`, work);
    await shot("1-work.png");
    const replyTap = await tap(".pane.p-agents .row.agent .side-reply"); await sleep(600);
    const chip = await js(`(() => { const c = document.querySelector('[data-testid="ai.chat.about"]'); return {focus: document.activeElement ? document.activeElement.id : "", chip: c ? c.textContent.trim().slice(0, 60) : ""}; })()`);
    say(replyTap && chip.chip !== "", `a tap on Reply opens Chat replying about that row (${chip.chip || "no chip text"})`, chip);
    await shot("1b-reply.png");
    await b.evalJs(`(() => { const x = document.querySelector("#composer"); if (x) x.blur(); })()`); await sleep(300); // the reply chip stays; the box lets go (as a tap elsewhere on a phone does)
    await tap(".tabs .tab-agents"); await sleep(800);
    // 2. the Filter menu (to-do #2463): on and off told apart by a tick in a filled box, not only a colour
    if (!await js(`document.querySelector('[data-testid="ai.agents.filters.toggle"]').getAttribute("aria-expanded") === "true"`)) { await tap('[data-testid="ai.agents.filters.toggle"]'); await sleep(500); }
    await tap('[data-testid="ai.agents.kind.job"]'); await sleep(800);
    const kinds = await js(`[...document.querySelectorAll(".kind-row")].map(c => ({k: c.getAttribute("data-testid").split(".").pop(), on: c.getAttribute("aria-checked") === "true", mark: !!c.querySelector(".kind-mark"), bg: getComputedStyle(c.querySelector(".kind-box")).backgroundColor}))`);
    const onK = kinds.filter(k => k.on), offK = kinds.filter(k => !k.on);
    say(onK.length > 0 && offK.length > 0 && onK.every(k => k.mark) && offK.every(k => !k.mark) && onK.every(k => offK.every(o => o.bg !== k.bg)), `Filter menu: on kinds carry ✓ in a filled box, off ones neither (${kinds.map(k => k.k + (k.on ? " on" : " off")).join(", ")})`, kinds);
    // a tapped chip is not left drawn hovered (sticky :hover on touch): its border is a chip's at rest
    const border = await js(`(() => { const c = document.querySelector('[data-testid="ai.agents.kind.job"]'); return {hover: matchMedia("(hover: hover)").matches, bg: getComputedStyle(c).backgroundColor, accent: getComputedStyle(document.documentElement).getPropertyValue("--accent").trim()}; })()`);
    say(!border.hover && !/rgb\((28, 35, 64)\)/.test(border.bg || ""), `the row just tapped (now off) is not left lit as hovered (${border.bg})`, border);
    await shot("2-filters.png");
    await tap('[data-testid="ai.agents.kind.job"]'); await sleep(500);
    await tap('[data-testid="ai.agents.filters.backdrop"]'); await sleep(300);
    // 3. the header's notices: open, then a tap outside closes them
    const opened = await tap('[data-testid="board.notices.open"]'); await sleep(500);
    const list = await js(`!!document.querySelector('[data-testid="board.noticesList"]')`);
    await shot("3-notices-open.png");
    const at = await js(`(() => { const r = document.querySelector(".panes").getBoundingClientRect(); return {x: 195, y: Math.round(r.bottom - 60)}; })()`);
    await b.send("Input.dispatchTouchEvent", {type: "touchStart", touchPoints: [at]}); await b.send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []}); await sleep(500);
    const shut = await js(`!document.querySelector('[data-testid="board.noticesList"]')`);
    say(opened && list && shut, `the header's notice opens its list, and a tap outside closes it (open ${list}, closed ${shut})`, {opened, list, shut});
    // 4. Chat: a message while Claude is off; the away note's "#n" goes to his message
    await tap(".tabs .tab-chat"); await sleep(800);
    await b.evalJs(`(() => { const x = document.querySelector("#composer"); x.focus(); document.execCommand("insertText", false, "Is the Tuner build up?"); })()`); await sleep(200);
    await tap('[data-testid="ai.chat.send"]'); await sleep(mac ? 5000 : 2500);
    await b.evalJs(`document.activeElement && document.activeElement.blur()`); await sleep(300);
    const ref = await js(`(() => { const n = [...document.querySelectorAll(".chatlog .bubble.theirs")].filter(x => /(is|are) saved and Claude/.test(x.textContent)).pop(); if (!n) return null; const l = n.querySelector("button.ref"); return {text: n.textContent.slice(0, 140), id: l ? l.getAttribute("data-testid") : "", title: l ? l.title : "", todo: !!n.querySelector('[data-testid^="ai.ref.todo."], [data-testid^="ai.ref.missing."]')}; })()`);
    say(ref && /^ai\.ref\.msg\.\d+$/.test(ref.id) && !ref.todo, `the away note's "#n" links to his message, not a to-do (${ref && ref.id}: ${ref && ref.title})`, ref);
    if (ref && ref.id) {
      await b.evalJs(`(() => { const l = document.querySelector(".chatlog"); l.scrollTop = 0; })()`); await sleep(300);
      await tap(`[data-testid="${ref.id}"]`); await sleep(900);
      const n = ref.id.split(".").pop();
      const seen = await js(`(() => { const m = document.querySelector('[data-testid="ai.chat.msg.${n}"]'); if (!m) return null; const r = m.getBoundingClientRect(), l = document.querySelector(".chatlog").getBoundingClientRect(); return {inView: r.bottom > l.top && r.top < l.bottom, text: m.textContent.slice(0, 40)}; })()`);
      say(seen && seen.inView, `a tap on it shows message #${n} (${seen && seen.text})`, seen);
      await shot("4-away-link.png");
    }
    // 5. the tapbacks are named in words
    await b.evalJs(`(() => { const r = [...document.querySelectorAll(".chatlog .bubble.theirs .react-btn")].pop(); if (r) { r.scrollIntoView({block: "center"}); r.click(); } })()`); await sleep(500);
    const names = await js(`[...document.querySelectorAll(".react-bar .react-opt")].map(o => o.getAttribute("aria-label") + "=" + o.textContent)`);
    say(names.length === 5 && names.every(x => /^[A-Z][a-z]+=/.test(x)), `each tapback has a name in words (${names.join(", ")})`, names);
    await shot("5-reactions.png");
    // review round 1: a tap outside the open bar closes it, as the other popovers
    await tap(".top .brand"); await sleep(400);
    const barShut = await js(`!document.querySelector(".react-bar")`);
    say(barShut, "a tap outside the open reactions bar closes it", barShut);
    // 6. a long paste: the box shows where the caret is (its end), not its first lines
    const long = Array.from({length: 40}, (_, i) => `Line ${i + 1} of the pasted log`).join("\n");
    await b.evalJs(`(() => { const x = document.querySelector("#composer"); x.focus(); x.value = ""; x.dispatchEvent(new Event("input", {bubbles: true})); })()`); await sleep(300);
    await b.send("Input.insertText", {text: long}); await sleep(700);
    const box = await js(`(() => { const x = document.querySelector("#composer"); return {top: Math.round(x.scrollTop), h: x.clientHeight, all: x.scrollHeight, end: x.selectionEnd === x.value.length}; })()`);
    say(box.all > box.h && box.top + box.h >= box.all - 4 && box.end, `after a 40-line paste the box is scrolled to the caret at its end (${box.top} + ${box.h} of ${box.all})`, box);
    await shot("6-paste.png");
    await b.evalJs(`(() => { const x = document.querySelector("#composer"); x.value = ""; x.dispatchEvent(new Event("input", {bubbles: true})); x.blur(); })()`); await sleep(300);
    // 7. blocked notifications say why in words (Settings > General)
    await b.send("Browser.setPermission", {permission: {name: "notifications"}, setting: "denied"}).catch(() => {});
    await b.send("Page.reload", {ignoreCache: false}); await sleep(mac ? 7000 : 3500);
    await tap("#settings-btn"); await sleep(600);
    await tap('[data-testid="board.settingsTab.general"]'); await sleep(600);
    await b.evalJs(`(() => { const s = document.querySelector('[data-testid="board.browserNotify"]'); if (s) s.scrollIntoView({block: "center"}); })()`); await sleep(400);
    const why = await js(`(() => { const c = document.querySelector('[data-testid="board.browserNotify.slot"] .nr-notify'); const w = document.querySelector('[data-testid="board.browserNotify.why"]'); return {chip: c ? c.textContent : "", why: w && !w.hidden ? w.textContent : ""}; })()`);
    say(why.chip === "Notifications blocked" && /site settings/.test(why.why), `blocked notifications say why in words beside the chip ("${why.why.slice(0, 70)}…")`, why);
    await shot("7-notify-blocked.png");
  } finally { await b.close(); }
  return failed;
}

// To-do #2017 (left from the review of PR #424): the board on a phone (390 px, touch), over the relay when `mac` is
// given (relay-dev.mjs). Chat: no "question for you" line in the header while Chat (and its card) is on screen; All /
// Starred keeps the lane's 16 px from the edge. Work: an agent row's buttons end at the row's right, each row alike, the
// first beside the times (ROW_CHECK: no line of buttons alone); Details names the change with the tab's word; Ask Claude
// goes to the bridge (the row then says it was asked), never "does not work through the relay". Exit 1 on a failure.
// To-do #2489: the usage popover's Pacing on a phone (390 touch) paired through the relay (relay-dev.mjs): Auto, Manual
// and Pin are live, each tap reaches the Mac bridge (its GET /v1/pacing says so), the controls are 44 px and inside the
// screen. --before: only pictures, no checks (the read-only popover of an older build).
async function pacingRun(port, out, mac, before = false) {
  fs.mkdirSync(out, {recursive: true});
  const b = await launch();
  let failed = 0;
  const say = (ok, what, got) => { if (!ok) failed++; console.log(`${ok ? "ok    " : "FAILED"} ${what}${ok ? "" : ": " + JSON.stringify(got)}`); };
  const shot = async name => { const f = path.join(out, name); fs.writeFileSync(f, Buffer.from((await b.send("Page.captureScreenshot", {format: "png", captureBeyondViewport: false})).data, "base64")); console.log(`       picture ${f}`); };
  const js = async e => JSON.parse(await b.evalJs(`JSON.stringify(${e})`));
  const tap = async sel => { const at = await js(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; e.scrollIntoView({block: "center"}); const r = e.getBoundingClientRect(); return {x: r.left + r.width / 2, y: r.top + r.height / 2}; })()`); if (!at) return false; await b.send("Input.dispatchTouchEvent", {type: "touchStart", touchPoints: [at]}); await b.send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []}); await sleep(200); return true; };
  const macMode = () => new Promise(resolve => http.get({host: "127.0.0.1", port: mac, path: "/v1/pacing", headers: {host: "127.0.0.1:" + mac}}, res => { let t = ""; res.on("data", d => { t += d; }); res.on("end", () => { try { resolve(JSON.parse(t)); } catch { resolve(null); } }); }).on("error", () => resolve(null)));
  const until = async (what, f, ms = 15000) => { const end = Date.now() + ms; for (;;) { const v = await f(); if (v) return v; if (Date.now() > end) return null; await sleep(300); } };
  const top = () => b.evalJs(`(() => { const p = document.querySelector('[data-testid="board.planPopover"]'); if (p) p.scrollTop = 0; })()`);
  const sizes = () => js(`[...document.querySelectorAll('[data-testid="board.planPopover.pacing"] button')].filter(e => e.offsetParent).map(e => { const r = e.getBoundingClientRect(); return {t: e.textContent.trim(), w: Math.round(r.width), h: Math.round(r.height), out: r.left < 0 || r.right > innerWidth + 0.5, disabled: e.disabled}; })`);
  try {
    await b.send("Emulation.setDeviceMetricsOverride", {width: 390, height: 844, deviceScaleFactor: 2, mobile: true});
    await b.send("Emulation.setTouchEmulationEnabled", {enabled: true, maxTouchPoints: 5});
    const at = await pairRelay(b, port, mac); say(/\?link=/.test(at), `paired with the Mac bridge (${mac}) through the relay (${at})`, at);
    await until("the usage chip", () => js(`!!document.querySelector("#plan-chip-btn")`), 20000);
    await tap("#plan-chip-btn"); await sleep(800);
    await shot("1-popover.png");
    if (before) return failed;
    const modes = await js(`[...document.querySelectorAll('[data-testid^="board.planPopover.pacing.mode."]')].map(e => ({t: e.textContent, disabled: e.disabled}))`);
    say(modes.length === 3 && modes.every(m => !m.disabled), `Auto, Manual and Pin are live on the paired phone`, modes);
    say(!(await js(`!!document.querySelector('[data-testid="board.planPopover.pacingReadOnly"]')`)), `no "open this board on the Mac" line`, null);
    await tap('[data-testid="board.planPopover.pacing.mode.manual"]');
    let m = await until("manual", async () => { const v = await macMode(); return v && v.mode === "manual" && v; });
    say(!!m, `Manual reached the Mac bridge through the relay (mode ${m && m.mode})`, m);
    await sleep(1200);
    const before2 = m ? m.onPace : 0;
    await tap('[data-testid="board.planPopover.pacing.onPace.more"]');
    m = await until("onPace+1", async () => { const v = await macMode(); return v && v.onPace === before2 + 1 && v; });
    say(!!m, `More on "Most workers when not over pace" saved ${before2 + 1} on the Mac`, m);
    await sleep(1200); await top(); await shot("2-manual.png");
    const sz = await sizes();
    say(sz.every(x => x.w >= 44 && x.h >= 44 && !x.out), `every Pacing control at least 44 px and inside the 390 px screen`, sz.filter(x => x.w < 44 || x.h < 44 || x.out));
    await tap('[data-testid="board.planPopover.pacing.mode.pin"]'); await sleep(600);
    say(await js(`!!document.querySelector('[data-testid="board.planPopover.pacing.pinSave"]')`), `Pin opens the pin's count and how long`, null);
    say(await js(`document.querySelector('[data-testid="board.planPopover.pacing.mode.pin"]').classList.contains("asked")`), `while the pin is being set, Pin is outlined (Manual keeps the fill: still in force)`, null);
    await shot("3-pin-draft.png");
    await tap('[data-testid="board.planPopover.pacing.pinSave"]');
    m = await until("pin", async () => { const v = await macMode(); return v && v.mode === "pin" && v; });
    say(!!m, `Pin saved on the Mac (${m && m.limit} until ${m && m.pin && new Date(m.pin.until).toISOString()})`, m);
    await sleep(1200); await top(); await shot("4-pinned.png");
    await tap('[data-testid="board.planPopover.pacing.mode.auto"]');
    m = await until("auto", async () => { const v = await macMode(); return v && v.mode === "auto" && v; });
    say(!!m, `Auto back on the Mac (limit ${m && m.limit})`, m);
    await sleep(1200); await top(); await shot("5-auto.png");
    say(!(await js(`!!document.querySelector('[data-testid="board.planPopover.pacingError"]')`)), `no refusal shown`, await js(`(document.querySelector('[data-testid="board.planPopover.pacingError"]') || {}).textContent || ""`));
  } catch (err) { failed++; console.log("FAILED " + err.message); }
  finally { await b.close(); }
  return failed;
}

async function phoneLeftRun(port, out, mac = 0) {
  fs.mkdirSync(out, {recursive: true});
  const b = await launch(); const url = `http://127.0.0.1:${port}/board/`;
  let failed = 0;
  const say = (ok, what, got) => { if (!ok) failed++; console.log(`${ok ? "ok    " : "FAILED"} ${what}${ok ? "" : ": " + JSON.stringify(got)}`); };
  const shot = async name => { const f = path.join(out, name); fs.writeFileSync(f, Buffer.from((await b.send("Page.captureScreenshot", {format: "png"})).data, "base64")); console.log(`       picture ${f}`); };
  const js = async e => JSON.parse(await b.evalJs(`JSON.stringify(${e})`));
  const tap = async sel => { const at = await js(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; e.scrollIntoView({block: "center"}); const r = e.getBoundingClientRect(); return {x: r.left + r.width / 2, y: r.top + r.height / 2}; })()`); if (!at) return false; await b.send("Input.dispatchTouchEvent", {type: "touchStart", touchPoints: [at]}); await b.send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []}); await sleep(200); return true; };
  try {
    await b.send("Emulation.setDeviceMetricsOverride", {width: 390, height: 844, deviceScaleFactor: 2, mobile: true});
    await b.send("Emulation.setTouchEmulationEnabled", {enabled: true, maxTouchPoints: 5});
    if (mac) { const at = await pairRelay(b, port, mac); say(/\?link=/.test(at), `paired with the Mac bridge (${mac}) through the relay (${at})`, at); await sleep(1500); }
    else { await b.send("Page.navigate", {url}); await sleep(600); await b.evalJs(`localStorage.clear()`); await b.send("Page.reload", {ignoreCache: true}); await sleep(2800); }
    // 1. Chat: the header points at Chat only when Chat is not on screen; All / Starred off the edge
    await tap(".tabs .tab-chat"); await sleep(mac ? 2500 : 1000);
    const chat = await js(`(() => { const q = document.querySelector('[data-testid="board.questions"]'); const card = document.querySelector('.p-chat .card'); const sw = document.querySelector(".p-chat .mode-switch"); const r = sw ? sw.getBoundingClientRect() : null; return {line: q ? q.textContent : "", card: !!card, gap: r ? Math.round(innerWidth - r.right) : -1}; })()`);
    say(chat.card && chat.line === "", `Chat with a question card on screen: no "question for you" line in the header (${chat.line || "none"})`, chat);
    say(chat.gap >= 12, `All / Starred sits ${chat.gap} px from the right edge (the lane's own padding, not pulled to the edge)`, chat);
    await shot("1-chat.png");
    // 2. Work: the line is back while Chat is off screen; the rows' buttons
    await tap(".tabs .tab-agents"); await sleep(mac ? 3000 : 1200);
    const line = await js(`(() => { const q = document.querySelector('[data-testid="board.questions"]'); return q ? q.textContent : ""; })()`);
    say(/question/.test(line), `on Work the header still says it (${line})`, line);
    const m = JSON.parse(await b.evalJs(ROW_CHECK));
    say(m.alone.length === 0 && m.over.length === 0, `Work at 390 touch: no line of buttons alone, none past the row's edge`, m);
    const rows = await js(`(() => {
      const vis = e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).display !== "none"; };
      return [...document.querySelectorAll(".pane.p-agents .row.agent:not(.watcher-row)")].filter(vis).map(row => {
        const side = row.querySelector(".status-text .row-side"); if (!side) return null;
        const bs = [...side.querySelectorAll("button.chip")].filter(vis); if (!bs.length) return null;
        const rr = row.getBoundingClientRect(), last = bs[bs.length - 1].getBoundingClientRect(), first = bs[0].getBoundingClientRect();
        const meta = row.querySelector(".status-text .meta"); const mr = meta ? meta.getBoundingClientRect() : null;
        return {id: row.getAttribute("data-testid"), btns: bs.map(x => x.textContent.trim()), fromRight: Math.round(rr.right - last.right), firstTop: Math.round(first.top - rr.top), metaTop: mr ? Math.round(mr.top - rr.top) : null, metaH: mr ? Math.round(mr.height) : null};
      }).filter(Boolean);
    })()`);
    const rights = rows.map(r => r.fromRight);
    say(rows.length >= 2 && Math.max(...rights) - Math.min(...rights) <= 2, `each agent row's buttons end at its right, alike (${rows.map(r => r.btns.join("/") + " " + r.fromRight + "px").join(", ")})`, rows);
    await shot("2-work.png");
    // 3. Details: the change named with the tab's word
    const tabWord = await js(`(() => { const t = document.querySelector(".tabs .tab-mrs"); return t ? t.textContent.replace(/[0-9\\s]+$/, "").trim() : ""; })()`);
    const piano = `[...document.querySelectorAll(".pane.p-agents .row.agent")].find(x => /Piano store build/.test(x.textContent))`;
    await b.evalJs(`(() => { const r = ${piano}; const o = r && r.querySelector(".row-btn"); if (o) o.click(); })()`); await sleep(900);
    const facts = await js(`(() => { const r = ${piano}; return r ? [...r.querySelectorAll(".details .fact .k")].map(k => k.textContent) : []; })()`);
    const openmr = await js(`(() => { const r = ${piano}; const a = r && r.querySelector(".details .openmr"); return a ? a.textContent : ""; })()`);
    const one = tabWord.replace(/s$/, "");
    say(!!one && facts.includes(one) && !facts.includes(one === "PR" ? "MR" : "PR") && openmr === `Open ${one} ↗`, `Details names the change as the tab does (tab "${tabWord}": ${facts.join(", ")}; "${openmr}")`, {tabWord, facts, openmr});
    await b.evalJs(`(() => { const r = ${piano}; const d = r && r.querySelector(".details"); if (d) d.scrollIntoView({block: "center"}); })()`); await sleep(400);
    await shot("3-details.png");
    // 4. Ask Claude goes to the bridge: the row then says it was asked
    const askSel = await js(`(() => { const r = ${piano}; const a = r && r.querySelector('[data-testid^="ai.agents.ask."]:not([data-testid*=".note."])'); return a ? a.getAttribute("data-testid") : ""; })()`);
    const tapped = askSel ? await tap(`[data-testid="${askSel}"]`) : false;
    await sleep(mac ? 5000 : 2000);
    const asked = await js(`(() => { const r = ${piano}; const a = r && r.querySelector('[data-testid^="ai.agents.asked."]'); const n = r && r.querySelector('[data-testid^="ai.agents.ask.note."]'); const s = r && r.querySelector('[data-testid^="ai.agents.askSent."]'); return {asked: a ? a.textContent : "", note: n ? n.textContent : "", sent: s ? s.textContent + (s.disabled ? " disabled" : "") : ""}; })()`);
    say(tapped && /^Asked Claude/.test(asked.asked) && asked.note === "" && asked.sent === "Asked disabled", `Ask Claude${mac ? " through the relay" : ""} reaches the bridge: "${asked.asked || asked.note}"; the button stays as a disabled "${asked.sent}"`, asked);
    await b.evalJs(`(() => { const r = ${piano}; const a = r && r.querySelector('[data-testid^="ai.agents.asked."]'); if (a) a.scrollIntoView({block: "center"}); })()`); await sleep(400);
    await shot("4-asked.png");
  } finally { await b.close(); }
  return failed;
}

// To-dos #2138, #2139, #2063: the To do lane on a phone and every row's Reply. On 390 and 440 px touch: how far down the
// lane the first to-do starts (the From chips are one Filters row), and that a filter set there is named while the row is
// folded. On touch (390, 440, 1032) and with a mouse (1032, 1280): each row's Reply, as shown (hovered with a mouse), is
// inside its card and covers no other control of the page, and nothing covers it. Exit 1 on a failure.
export const REPLY_CHECK = `(row => {
  const box = (e, hit) => { const r = e.getBoundingClientRect(); let b = {l: r.left, t: r.top, r: r.right, b: r.bottom}; if (hit) { const a = getComputedStyle(e, "::after"); if (a.content !== "none" && a.position === "absolute") { const w = parseFloat(a.width) || 0, h = parseFloat(a.height) || 0, x = (r.left + r.right) / 2, y = (r.top + r.bottom) / 2; b = {l: Math.min(b.l, x - w / 2), t: Math.min(b.t, y - h / 2), r: Math.max(b.r, x + w / 2), b: Math.max(b.b, y + h / 2)}; } } return b; };
  const vis = e => { const r = e.getBoundingClientRect(); if (!r.width || !r.height) return false; for (let x = e; x; x = x.parentElement) { const s = getComputedStyle(x); if (s.visibility === "hidden" || s.pointerEvents === "none" || +s.opacity === 0) return false; } return true; };
  const name = e => e.getAttribute("data-testid") || e.className;
  const meet = (a, b) => Math.min(a.r, b.r) - Math.max(a.l, b.l) > 0.5 && Math.min(a.b, b.b) - Math.max(a.t, b.t) > 0.5;
  const lane = row.closest(".pane, .panel-body"), card = box(row);
  const replies = [...row.querySelectorAll(".row-reply, .row-extra, .side-reply")].filter(vis);
  const all = [...lane.querySelectorAll("button, a[href], input, select, summary")].filter(vis);
  const out = {n: replies.length, covers: [], outside: [], small: [], under: []};
  for (const p of replies) {
    const a = box(p), h = box(p, true);
    if (a.l < card.l || a.r > card.r || a.t < card.t || a.b > card.b) out.outside.push(name(p));
    for (const e of all) if (e !== p && !p.contains(e) && !e.contains(p) && (meet(h, box(e)))) out.covers.push(name(p) + " over " + name(e));
    if (matchMedia("(pointer: coarse)").matches && (h.r - h.l < 43.5 || h.b - h.t < 43.5)) out.small.push(name(p) + " " + Math.round(h.r - h.l) + "x" + Math.round(h.b - h.t));
    for (const [x, y] of [[a.l + 3, a.t + 3], [a.r - 3, a.t + 3], [a.l + 3, a.b - 3], [a.r - 3, a.b - 3], [(a.l + a.r) / 2, (a.t + a.b) / 2]]) { const e = document.elementFromPoint(x, y); if (e && y > 0 && y < innerHeight && !p.contains(e) && !e.contains(p)) out.under.push(name(p) + " under " + name(e)); }
  }
  return out;
})`;
async function replyRun(port, out) {
  fs.mkdirSync(out, {recursive: true});
  const b = await launch(); const url = `http://127.0.0.1:${port}/board/`;
  let failed = 0;
  const say = (ok, what, got) => { if (!ok) failed++; console.log(`${ok ? "ok    " : "FAILED"} ${what}${ok ? "" : ": " + JSON.stringify(got)}`); };
  const js = async e => JSON.parse(await b.evalJs(`(async () => JSON.stringify(await (${e})))()`));
  const shot = async name => { const f = path.join(out, name + ".png"); fs.writeFileSync(f, Buffer.from((await b.send("Page.captureScreenshot", {format: "png"})).data, "base64")); console.log(`       picture ${f}`); };
  const click = async sel => { await b.evalJs(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (e) e.click(); })()`); await sleep(600); };
  const open = async (w, h, touch, ts) => {
    await b.send("Emulation.setDeviceMetricsOverride", {width: w, height: h, deviceScaleFactor: w < 500 ? 2 : 1, mobile: w < 500});
    await b.send("Emulation.setTouchEmulationEnabled", {enabled: touch, maxTouchPoints: touch ? 5 : 1});
    await b.send("Page.navigate", {url}); await sleep(600);
    await b.evalJs(`(() => { localStorage.clear(); localStorage.setItem("board.textSize", ${JSON.stringify(ts)}); if (${w >= 500}) { localStorage.setItem("board.chat", "1"); localStorage.setItem("board.lanes", ${JSON.stringify(JSON.stringify({...STATES.default, hidden: ["chat"]}))}); } })()`);
    await b.send("Page.reload", {ignoreCache: true}); await sleep(2800);
  };
  const lanes = {todos: "ai.todos.panel", agents: "ai.agents.panel", mrs: "ai.changes.panel"};
  const sweep = async (label, lane, mouse) => {
    const sel = `[data-testid="${lanes[lane]}"] .row`;
    const n = await js(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
    const bad = {none: [], covers: [], outside: [], small: [], under: []};
    for (let i = 0; i < n; i++) {
      const row = `[...document.querySelectorAll(${JSON.stringify(sel)})][${i}]`;
      const at = await js(`(() => { const r = ${row}; if (!r || !r.offsetParent) return null; r.scrollIntoView({block: "center"}); const c = r.getBoundingClientRect(); return {x: c.left + Math.min(60, c.width / 2), y: c.top + c.height / 2, id: r.getAttribute("data-testid"), reply: !!r.querySelector(".row-act")}; })()`);
      if (!at) continue;
      if (mouse) { await b.send("Input.dispatchMouseEvent", {type: "mouseMoved", x: at.x, y: at.y}); await sleep(30); }
      const m = await js(`(${REPLY_CHECK})(${row})`);
      if (at.reply && !m.n) bad.none.push(at.id);
      for (const k of ["covers", "outside", "small", "under"]) bad[k].push(...m[k]);
    }
    say(n > 0 && Object.values(bad).every(x => !x.length), `${label}: Reply on ${n} rows is inside its card, covers no control and nothing covers it`, bad);
  };
  try {
    for (const w of [390, 440]) for (const ts of ["default", "huge"]) {
      await open(w, 844, true, ts); await click(".tabs .tab-todos");
      const top = await js(`(() => { const p = document.querySelector('[data-testid="ai.todos.panel"]').getBoundingClientRect(), pane = document.querySelector(".pane.p-todos").getBoundingClientRect(); const r = [...document.querySelectorAll(".pane.p-todos .row.todo")][0].getBoundingClientRect(), f = document.querySelector('[data-testid="ai.todos.panel"] .rows').getBoundingClientRect(); return {panel: Math.round(f.top - p.top), lane: Math.round(f.top - pane.top), firstRow: Math.round(r.top - pane.top), screen: Math.round(r.top), shut: !!document.querySelector('[data-testid="ai.todos.filters.toggle"]')}; })()`);
      say(top.shut && (ts !== "default" || top.lane <= 240), `${w} touch ${ts}: the lane's rows start ${top.lane} px down it (the panel's own controls ${top.panel} px; the first to-do ${top.firstRow} px down, ${top.screen} on the screen)`, top);
      await shot(`todo-${w}-${ts}-folded`);
      await click('[data-testid="ai.todos.filters.toggle"]'); await shot(`todo-${w}-${ts}-open`);
      await click('[data-testid="ai.todos.from.question"]'); await click('[data-testid="ai.todos.filters.toggle"]');
      const f = await js(`(() => { const s = document.querySelector('[data-testid="ai.todos.filters.summary"]'), c = document.querySelector('[data-testid="ai.todos.from.question"]'); return {summary: s ? s.textContent : "", chips: !!c && !!c.offsetParent}; })()`);
      say(/Questions/.test(f.summary) && !f.chips, `${w} touch ${ts}: folded, the row names the filter that is on (${f.summary})`, f);
      await shot(`todo-${w}-${ts}-filtered`);
    }
    // to-do #2143: the lane's own width decides, and a finger always folds: one to four lanes on an iPad and a desktop
    for (const [w, h, touch] of [[1032, 1376, true], [1376, 1032, true], [1280, 800, false]]) for (const hidden of [["chat", "agents", "mrs"], ["agents", "mrs"], ["mrs"], []]) {
      await open(w, h, touch, "default");
      await b.evalJs(`localStorage.setItem("board.lanes", ${JSON.stringify(JSON.stringify({...STATES.default, hidden}))})`); await b.send("Page.reload", {ignoreCache: true}); await sleep(2400);
      const m = await js(`(() => { const p = document.querySelector(".pane.p-todos"), q = p.getBoundingClientRect(), on = s => { const e = p.querySelector(s); return !!e && e.getBoundingClientRect().height > 0; }; return {lane: Math.round(q.width), room: Math.round(p.querySelector(".panel-body").getBoundingClientRect().width), rows: Math.round(p.querySelector(".rows").getBoundingClientRect().top - q.top), first: Math.round(p.querySelector(".row.todo").getBoundingClientRect().top - q.top), button: on(".todo-filters"), chips: on(".src-bar")}; })()`);
      const wide = !touch && m.room > 480;
      say(m.button === !wide && m.chips === wide && m.rows <= (touch ? 210 : 160), `${w} ${touch ? "touch" : "mouse"}, ${4 - hidden.length} lanes: a ${m.lane} px lane has ${wide ? "its chips" : "the Filters button"}, its rows start ${m.rows} px down, the first to-do ${m.first}`, m);
      await shot(`fold-${w}-${touch ? "touch" : "mouse"}-${4 - hidden.length}`);
    }
    for (const [w, touch] of [[390, true], [1032, true], [1280, false]]) {
      await open(w, 900, touch, "default"); if (w < 500) await click(".tabs .tab-todos");
      const ids = await js(`[...document.querySelectorAll(".pane.p-todos .row.todo:not(.open), .panel-body .row.todo:not(.open)")].map(r => r.getAttribute("data-testid"))`);
      for (const id of ids) await b.evalJs(`(() => { const r = document.querySelector('[data-testid="${id}"]:not(.open) .title'); if (r) r.click(); })()`);
      await sleep(600);
      const hs = await js(`[...document.querySelectorAll(".row.todo.open .q-options > button")].map(e => [e.textContent, Math.round(e.getBoundingClientRect().height)])`);
      await b.evalJs(`(() => { const e = document.querySelector(".row.todo.open .q-options > button"); if (e) e.scrollIntoView({block: "center"}); })()`); await sleep(200);
      say(hs.length > 1 && hs.every(([, x]) => x >= (touch ? 44 : 36)), `${w} ${touch ? "touch" : "mouse"}: ${hs.length} answer buttons of opened questions are at least ${touch ? 44 : 30} px tall`, hs);
      await shot(`answers-${w}-${touch ? "touch" : "mouse"}`);
    }
    for (const [w, touch, ts] of [[390, true, "default"], [390, true, "huge"], [440, true, "default"], [1032, true, "default"], [1032, true, "huge"], [1032, false, "default"], [1280, false, "default"], [1280, false, "huge"]]) {
      await open(w, 900, touch, ts);
      const how = `${w} ${touch ? "touch" : "mouse"} ${ts}`;
      for (const lane of ["agents", "mrs", "todos"]) {
        if (w < 500) await click(".tabs .tab-" + lane);
        for (const tab of lane === "todos" ? ["open", "claude", "later"] : [""]) { if (tab) await click(`[data-testid="ai.todos.tab.${tab}"]`); await sweep(`${how} ${lane} ${tab}`.trim(), lane, !touch); await shot(`reply-${w}-${touch ? "touch" : "mouse"}-${ts}-${lane}${tab}`); }
      }
    }
  } finally { await b.close(); }
  return failed;
}

// To-do #2244: typing on a phone with the keyboard up. The app's web view gets shorter when the keyboard comes up, so
// "keyboard up" here is a shorter window (the visual viewport shrinks with it). Per phone (320, 390, 440: keyboard down
// and up heights as on the iPhone with the app's bar under the page): the header, lane bar, All / Starred and Hands-free
// step aside while the box has the focus, the log gets most of the screen, Send keeps the box (he types on), a long
// message scrolls inside a capped box with Send on screen, the keyboard going down lets the box go (the chrome comes
// back) and one tap brings typing back. An iPad (1194 touch) and a desktop (1280 mouse, and 390 mouse) never change.
export const KEYBOARD_PHONES = [[390, 740, 400], [440, 850, 488], [320, 490, 250]];
const HF_SWITCH = `(() => { const e = document.querySelector('[data-testid="ai.chat.handsfree"]'); return e && {disabled: e.disabled || e.getAttribute("aria-disabled") === "true", row: e.getAttribute("aria-label")}; })()`;
async function keyboardRun(port, out) {
  fs.mkdirSync(out, {recursive: true});
  const b = await launch(); const url = `http://127.0.0.1:${port}/board/`;
  let failed = 0;
  const say = (ok, what, got) => { if (!ok) failed++; console.log(`${ok ? "ok    " : "FAILED"} ${what}${ok ? "" : ": " + JSON.stringify(got)}`); };
  const shot = async name => { const r = await b.send("Page.captureScreenshot", {format: "png"}); fs.writeFileSync(path.join(out, name), Buffer.from(r.data, "base64")); };
  const js = async e => JSON.parse(await b.evalJs(`JSON.stringify(${e})`));
  const tap = async sel => { const at = await js(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const r = e.getBoundingClientRect(); return {x: r.left + r.width / 2, y: r.top + r.height / 2}; })()`); if (!at) return false; await b.send("Input.dispatchTouchEvent", {type: "touchStart", touchPoints: [at]}); await b.send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []}); await sleep(250); return true; };
  const type = async t => { await b.evalJs(`document.execCommand("insertText", false, ${JSON.stringify(t)})`); await sleep(250); };
  const size = async (width, height, touch) => { await b.send("Emulation.setDeviceMetricsOverride", {width, height, deviceScaleFactor: 2, mobile: touch}); await b.send("Emulation.setTouchEmulationEnabled", {enabled: touch, maxTouchPoints: touch ? 5 : 1}); await sleep(700); };
  const STATE = `(() => { const box = document.getElementById("composer"); const h = s => { const e = document.querySelector(s); if (!e || getComputedStyle(e).display === "none") return 0; return Math.round(e.getBoundingClientRect().height); }; const send = document.querySelector('[data-testid="ai.chat.send"]').getBoundingClientRect(); const br = box.getBoundingClientRect(); return {inner: innerHeight, typing: document.documentElement.classList.contains("phone-typing"), focus: document.activeElement === box, log: h(".chatlog"), top: h(".board > .top"), tabs: h(".board > .tabs"), laneHead: h(".pane.p-chat .lane-head") || h(".tabs .bar-chat-mode"), hf: h(".compose-row .hf-round"), boxH: Math.round(br.height), boxOn: br.top >= 0 && br.bottom <= innerHeight + 1, sendOn: send.top >= 0 && send.bottom <= innerHeight + 1 && send.height >= 44, scrolls: box.scrollHeight > box.clientHeight + 1 && getComputedStyle(box).overflowY === "auto", value: box.value}; })()`;
  const open = async (w, h, touch) => {
    await size(w, h, touch);
    await b.send("Page.navigate", {url}); await sleep(600);
    await b.evalJs(`localStorage.clear()`);
    await b.send("Page.reload", {ignoreCache: true}); await sleep(2800);
    await b.evalJs(`(() => { const t = document.querySelector(".tabs .tab-chat"); if (t) t.click(); })()`); await sleep(1000);
  };
  try {
    await b.send("Emulation.setFocusEmulationEnabled", {enabled: true});
    // the app's Hands-free row (the screenshots run's stand-in for the app's side, Bridge/Native.js)
    await b.send("Page.addScriptToEvaluateOnNewDocument", {source: `globalThis.nrNativeStandIn = {features: {handsFree: true}, postMessage() {}};`});
    for (const [w, down, up] of KEYBOARD_PHONES) {
      await open(w, down, true);
      const d = await js(STATE);
      say(!d.typing && d.top > 0 && d.tabs > 0 && d.laneHead > 0 && d.hf > 0, `${w}: keyboard down, the header, lane bar, All / Starred and Hands-free show (log ${d.log} of ${d.inner} px)`, d);
      const hf = await js(HF_SWITCH);
      say(hf && !hf.disabled && !/not answered/.test(hf.row), `${w}: the bridge has answered, so Hands-free can be switched on`, hf);
      await shot(`kb-${w}-1-down.png`);
      await tap("#composer"); await size(w, up, true);
      const u = await js(STATE);
      say(u.typing && u.focus && !u.top && !u.tabs && !u.laneHead && !u.hf, `${w}: typing with the keyboard up, the header, lane bar, All / Starred and Hands-free step aside`, u);
      say(u.log >= u.inner * 0.55 && u.boxOn && u.sendOn, `${w}: the messages get ${u.log} of ${u.inner} px; the box and a 44 px Send on screen`, u);
      await shot(`kb-${w}-2-up.png`);
      // UI review: a note's Reply tapped while typing starts the reply (the bars stay away while the keyboard is up)
      await b.evalJs(`(() => { const r = [...document.querySelectorAll(".chatlog .bubble .reply-btn")].pop(); if (r) { r.setAttribute("data-kb-reply", "1"); r.scrollIntoView({block: "center"}); } })()`); await sleep(200);
      await tap("[data-kb-reply]"); await sleep(400);
      const rp = await js(`(() => ({about: !!document.querySelector('[data-testid="ai.chat.about"]'), typing: document.documentElement.classList.contains("phone-typing"), top: !!document.querySelector(".board > .top") && getComputedStyle(document.querySelector(".board > .top")).display !== "none"}))()`);
      say(rp.about && rp.typing && !rp.top, `${w}: Reply on a note tapped while typing starts the reply; the bars stay away`, rp);
      await shot(`kb-${w}-2b-reply.png`);
      await tap('[data-testid="ai.chat.about.clear"]'); await tap("#composer");
      await type("First message from the phone"); await tap('[data-testid="ai.chat.send"]'); await sleep(600);
      const s = await js(STATE);
      say(s.focus && s.typing && s.value === "", `${w}: after Send the box keeps the focus (and the keyboard), empty, still typing`, s);
      await type("and one more"); const s2 = await js(STATE);
      say(s2.value === "and one more", `${w}: he types on after the send (${JSON.stringify(s2.value)})`, s2);
      await shot(`kb-${w}-3-after-send.png`);
      await b.evalJs(`(() => { const x = document.getElementById("composer"); x.select(); })()`);
      await type(Array.from({length: 14}, (_, i) => `Line ${i + 1} of a long message typed on the phone`).join("\n")); await sleep(400);
      const l = await js(STATE);
      say(l.scrolls && l.boxOn && l.sendOn && l.log >= 60, `${w}: a 14-line message: the box ${l.boxH} px scrolls inside, Send on screen, the log keeps ${l.log} px`, l);
      await shot(`kb-${w}-4-long.png`);
      await tap('[data-testid="ai.chat.send"]'); await sleep(600);
      await size(w, down, true); await sleep(400); // the keyboard's ✓: the keyboard goes down
      const g = await js(STATE);
      say(!g.focus && !g.typing && g.top > 0 && g.tabs > 0 && g.hf > 0, `${w}: keyboard down, the box lets go and the header, lane bar and Hands-free come back`, g);
      await shot(`kb-${w}-5-down-again.png`);
      await tap("#composer"); await size(w, up, true);
      const a = await js(STATE);
      say(a.focus && a.typing && a.boxOn, `${w}: one tap on the box and he types again`, a);
      await type("typing again"); await shot(`kb-${w}-6-typing-again.png`);
    }
    for (const [w, h, touch, what] of [[1194, 834, true, "an iPad (1194 touch)"], [1280, 900, false, "a desktop (1280 mouse)"], [390, 740, false, "a narrow desktop window (390 mouse)"]]) {
      await open(w, h, touch);
      const before = await js(STATE);
      const hf = await js(HF_SWITCH);
      say(hf && !hf.disabled && !/not answered/.test(hf.row), `${what}: Hands-free can be switched on`, hf);
      if (w > 500) {
        // the line before Project: as far from the last tab's word as from "Project"
        const g = await js(`(() => { const p = document.querySelector(".proj-pick"), t = [...document.querySelectorAll(".tabs .tab")].pop(), l = p.getBoundingClientRect().left; return {line: getComputedStyle(p).borderLeftWidth, before: Math.round(l - t.getBoundingClientRect().right + parseFloat(getComputedStyle(t).paddingRight)), after: Math.round(p.querySelector(".proj-word").getBoundingClientRect().left - l)}; })()`);
        say(g.line === "1px" && g.before >= 18 && Math.abs(g.before - g.after) <= 2, `${what}: the line stands ${g.before} px after the last tab's word and ${g.after} px before Project`, g);
      }
      await shot(`kb-${w}-bar.png`);
      await b.evalJs(`document.getElementById("composer").focus()`); await sleep(400);
      const f = await js(STATE);
      say(!f.typing && f.hf === before.hf && (w <= 500 || (f.top === before.top && f.tabs === before.tabs)), `${what}: the box focused is not phone typing (the narrow window keeps its own #2010 steps; header ${f.top} px, lane bar ${f.tabs} px)`, {before, f});
      await shot(`kb-${w}-${touch ? "touch" : "mouse"}-focused.png`);
    }
  } finally { await b.close(); }
  return failed;
}

// To-do #2277: the Work tab on a phone, as the owner sees it with work going on: the header, the notice line, the lane bar
// (tabs and Project) and the Work lane's own bar must leave the first worker card in the top third at 320 px, and on
// screen without a scroll at 390. At 320 and 390 touch (default and huge text), with 3, then 1 worker running (the
// seeded workers ended through the bridge's CLI: run it on a fresh dev.mjs). Every control 44 px under a finger and inside the window. An iPad
// (1194 touch) and a desktop (1280 mouse) are measured and written to <out>/worktab-wide.json; with --baseline <file>
// they must match it (the layouts that must not change).
const worktabStage = size => `try { localStorage.setItem("board.textSize", ${JSON.stringify(size)}); } catch {}`;
// ends running workers on the THROWAWAY bridge (through its own CLI) until n are left: 3, then 1 (a fresh dev.mjs each run)
async function keepRunning(port, n) {
  const j = await (await fetch(`http://127.0.0.1:${port}/v1/agents`)).json();
  const run = (j.agents || []).filter(x => x.state === "running").map(x => x.id);
  const cli = new URL("../../tests/helpers/run-bridge.mjs", import.meta.url).pathname;
  for (const id of run.slice(n)) spawnSync(process.execPath, [cli, "--agent-done", id, "--report", "Done (shots --worktab).", "--port", String(port)], {encoding: "utf8", cwd: os.tmpdir()});
  return Math.min(n, run.length);
}
export const WORKTAB_MEASURE = `JSON.stringify((() => {
  const vis = e => !!e && getComputedStyle(e).display !== "none" && e.getClientRects().length > 0;
  const r = e => { if (!vis(e)) return null; const x = e.getBoundingClientRect(); return {id: e.dataset.testid || e.className, x: Math.round(x.left), r: Math.round(x.right), y: Math.round(x.top), h: Math.round(x.height), w: Math.round(x.width)}; };
  const q = s => r(document.querySelector(s));
  const pane = document.querySelector(".pane.p-agents");
  // a worker's card: a ticket card (a to-do or story with its workers) or a worker's own row, in the page's order
  const cards = [...document.querySelectorAll(".pane.p-agents .rows .ticket, .pane.p-agents .rows .row.agent:not(.watcher-row):not(.just-finished)")].filter(vis);
  const small = [...document.querySelectorAll(".board > .top button, .board > .tabs button, .board > .tabs select, .pane.p-agents > .lane-head button")]
    .filter(vis).map(r).filter(c => c.h < 44 || c.w < 44 || (!/^board\.tab\./.test(c.id) && (c.x < 0 || c.r > innerWidth + 1))); // a tab may be off the edge: the lane bar scrolls sideways
  return {vw: innerWidth, inner: innerHeight, top: q(".board > .top"), tabs: q(".board > .tabs"), laneHead: pane && r(pane.querySelector(".lane-head")),
    bar: pane && r(pane.querySelector(".lane-head")), filters: pane && r(pane.querySelector(".work-filter")), card: r(cards[0]), cards: cards.length, small, big: document.documentElement.classList.contains("ts-big"), sideways: document.scrollingElement.scrollWidth - innerWidth}; })())`;
async function worktabRun(port, out, baseline) {
  fs.mkdirSync(out, {recursive: true});
  const b = await launch(); const url = `http://127.0.0.1:${port}/board/`;
  let failed = 0;
  const say = (ok, what, got) => { if (!ok) failed++; console.log(`${ok ? "ok    " : "FAILED"} ${what}${ok ? "" : ": " + JSON.stringify(got)}`); };
  const shot = async name => { const r = await b.send("Page.captureScreenshot", {format: "png"}); fs.writeFileSync(path.join(out, name), Buffer.from(r.data, "base64")); };
  const js = async e => JSON.parse(await b.evalJs(e));
  let stageId = null;
  const open = async (w, h, touch, size, running) => {
    await b.send("Emulation.setDeviceMetricsOverride", {width: w, height: h, deviceScaleFactor: 2, mobile: touch});
    await b.send("Emulation.setTouchEmulationEnabled", {enabled: touch, maxTouchPoints: touch ? 5 : 1});
    await b.send("Emulation.setEmulatedMedia", {features: touch ? [{name: "pointer", value: "coarse"}, {name: "hover", value: "none"}] : [{name: "pointer", value: "fine"}, {name: "hover", value: "hover"}]});
    if (stageId) await b.send("Page.removeScriptToEvaluateOnNewDocument", {identifier: stageId});
    stageId = (await b.send("Page.addScriptToEvaluateOnNewDocument", {source: worktabStage(size)})).identifier;
    await b.send("Page.navigate", {url}); await sleep(3000);
    await b.evalJs(`(() => { const t = document.querySelector(".tabs .tab-agents"); if (t && !t.classList.contains("on")) t.click(); })()`); await sleep(1200);
  };
  try {
    for (const running of [3, 1]) for (const [w, h] of [[390, 844], [320, 568]]) for (const size of ["default", "huge"]) {
      if (await keepRunning(port, running) !== running) say(false, `${running} workers running on the bridge (run it on a fresh dev.mjs)`, null);
      await open(w, h, true, size);
      const m = await js(WORKTAB_MEASURE);
      const tag = `${w} touch ${size}, ${running} running`;
      await shot(`worktab-${w}-${size}-${running}.png`);
      console.log(`       ${tag}: first card at y ${m.card && m.card.y} of ${m.inner} (top ${m.top && m.top.h}, tabs ${m.tabs && m.tabs.h}, lane head ${m.laneHead ? m.laneHead.h : 0}, work bar ${m.bar ? m.bar.h : 0}); ${m.cards} cards`);
      say(m.big === (size === "huge"), `${tag}: the text size is on`, m.big);
      const want = size === "huge" ? 0.5 : 1 / 3;
      say(!!m.card && m.card.y <= m.inner * want, `${tag}: the first worker card starts at y ${m.card && m.card.y} (at most ${Math.round(m.inner * want)}, ${Math.round(want * 100)}% of ${m.inner})`, m.card);
      say(m.small.length === 0, `${tag}: every control in the header, lane bar and Filters 44 px and inside the window`, m.small);
      say(m.sideways <= 0, `${tag}: no sideways scroll`, m.sideways);
    }
    const wide = {};
    for (const [w, h, touch, name] of [[1194, 834, true, "ipad"], [1280, 900, false, "desktop"]]) {
      await open(w, h, touch, "default");
      const m = await js(WORKTAB_MEASURE);
      await shot(`worktab-${name}.png`);
      wide[name] = {top: m.top, tabs: m.tabs, laneHead: m.laneHead, bar: m.bar, filters: m.filters, card: m.card};
      console.log(`       ${name}: first card at y ${m.card && m.card.y}`);
    }
    fs.writeFileSync(path.join(out, "worktab-wide.json"), JSON.stringify(wide, null, 1));
    if (baseline) {
      const before = JSON.parse(fs.readFileSync(baseline, "utf8"));
      for (const name of Object.keys(wide)) {
        const a = JSON.stringify(before[name]), z = JSON.stringify(wide[name]);
        say(a === z, `${name}: the same layout as the baseline (${baseline})`, a === z ? null : {before: before[name], now: wide[name]});
      }
    }
  } finally { await b.close(); }
  return failed;
}

// To-do #2463: Work's title row (to-do #3324: Now | Done, expand, then Filter with a menu of the four kinds) is one line at every
// width, and the menu's kinds still filter and are still saved on the device.
export const WORKBAR_MEASURE = `JSON.stringify((() => {
  const bar = document.querySelector(".pane.p-agents > .lane-head .lane-ctrls"), pane = document.querySelector(".pane.p-agents");
  if (!bar) return null;
  const kids = [...bar.children].filter(e => !e.classList.contains("work-filter-backdrop") && !e.classList.contains("work-filter-menu")).map(e => e.getBoundingClientRect());
  const b = bar.getBoundingClientRect(), p = pane.getBoundingClientRect();
  return {h: Math.round(b.height), tops: kids.map(r => Math.round(r.top)), right: Math.round(Math.max(...kids.map(r => r.right))), paneRight: Math.round(p.right), over: bar.scrollWidth - bar.clientWidth, small: [...bar.querySelectorAll("button")].map(x => Math.round(x.getBoundingClientRect().height)).filter(h => h < (matchMedia("(pointer: coarse)").matches ? 44 : 30)).length};
})())`;
async function workbarRun(port, out) {
  fs.mkdirSync(out, {recursive: true});
  const b = await launch(); const url = `http://127.0.0.1:${port}/board/`;
  let failed = 0;
  const say = (ok, what, got) => { if (!ok) failed++; console.log(`${ok ? "ok    " : "FAILED"} ${what}${ok ? "" : ": " + JSON.stringify(got)}`); };
  const js = async e => JSON.parse(await b.evalJs(e));
  const click = async sel => { await b.evalJs(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (e) e.click(); return !!e; })()`); await sleep(400); };
  const cases = [["lane 450 mouse", 1100, false, 450], ["lane 760 mouse", 1500, false, 760], ["390 touch", 390, true, 0], ["320 touch", 320, true, 0]];
  try {
    for (const [tag, w, touch, lane] of cases) {
      await b.send("Emulation.setDeviceMetricsOverride", {width: w, height: 800, deviceScaleFactor: 2, mobile: touch});
      await b.send("Emulation.setTouchEmulationEnabled", {enabled: touch, maxTouchPoints: touch ? 5 : 1});
      await b.send("Emulation.setEmulatedMedia", {features: touch ? [{name: "pointer", value: "coarse"}, {name: "hover", value: "none"}] : [{name: "pointer", value: "fine"}, {name: "hover", value: "hover"}]});
      await b.send("Page.navigate", {url}); await sleep(800);
      await b.evalJs(`(() => { localStorage.removeItem("board.workKindsOff"); ${lane ? `localStorage.setItem("board.lanes", ${JSON.stringify(JSON.stringify({v: 1, order: ["agents", "chat", "todos", "mrs"], hidden: ["todos", "mrs"], widths: {agents: lane}, last: null}))});` : `localStorage.removeItem("board.lanes");`} })()`);
      await b.send("Page.reload", {ignoreCache: true}); await sleep(3000);
      await b.evalJs(`(() => { const t = document.querySelector(".tabs .tab-agents"); if (t && !t.classList.contains("on")) t.click(); })()`); await sleep(800);
      const m = await js(WORKBAR_MEASURE);
      const slug = tag.replace(/ /g, "-");
      say(!!m && m.tops.every(t => Math.abs(t - m.tops[0]) <= 8) && m.h <= (touch ? 50 : 40), `${tag}: Now | Done and Filter on one line (row ${m && m.h} px)`, m);
      say(!!m && m.over <= 0 && m.right <= m.paneRight, `${tag}: nothing past the lane's edge`, m);
      say(!!m && m.small === 0, `${tag}: every bar button ${touch ? 44 : 30} px tall or more`, m);
      await click('[data-testid="ai.agents.filters.toggle"]');
      const menu = await js(`JSON.stringify([...document.querySelectorAll('.pane.p-agents [data-testid="ai.agents.filters.body"] .kind-row')].map(r => ({k: r.dataset.testid.split(".").pop(), on: r.getAttribute("aria-checked")})))`);
      say(menu.map(x => x.k).join() === "agent,job,service,process,install,watcher" && menu.every(x => x.on === "true"), `${tag}: the menu lists Agents, Jobs, Services, Processes, New versions, Watchers, all on`, menu);
      const mr = await js(`JSON.stringify((() => { const r = document.querySelector('[data-testid="ai.agents.filters.body"]').getBoundingClientRect(); return {l: Math.round(r.left), r: Math.round(r.right), vw: innerWidth}; })())`);
      say(mr.l >= 0 && mr.r <= mr.vw, `${tag}: the menu inside the window`, mr);
      const shot = await b.send("Page.captureScreenshot", {format: "png"}); fs.writeFileSync(path.join(out, `workbar-${slug}-menu.png`), Buffer.from(shot.data, "base64"));
      await click('[data-testid="ai.agents.kind.job"]');
      const off = await js(`JSON.stringify({hidden: (document.querySelector('[data-testid="ai.agents.filters.hidden"]') || {}).textContent || "", job: document.querySelector('[data-testid="ai.agents.kind.job"]').getAttribute("aria-checked"), open: !!document.querySelector('[data-testid="ai.agents.filters.body"]')})`);
      say(off.hidden === "1" && off.job === "false" && off.open, `${tag}: Jobs off: the button's count says 1, the menu stays open`, off);
      await click('[data-testid="ai.agents.filters.backdrop"]');
      say(!await js(`!!document.querySelector('[data-testid="ai.agents.filters.body"]')`), `${tag}: a tap outside closes the menu`, null);
      await b.send("Page.reload", {ignoreCache: true}); await sleep(3000);
      await b.evalJs(`(() => { const t = document.querySelector(".tabs .tab-agents"); if (t && !t.classList.contains("on")) t.click(); })()`); await sleep(800);
      const kept = await js(`JSON.stringify({hidden: (document.querySelector('[data-testid="ai.agents.filters.hidden"]') || {}).textContent || "", open: !!document.querySelector('[data-testid="ai.agents.filters.body"]')})`);
      say(kept.hidden === "1" && !kept.open, `${tag}: after a reload Jobs is still off and the menu shut`, kept);
      const s2 = await b.send("Page.captureScreenshot", {format: "png"}); fs.writeFileSync(path.join(out, `workbar-${slug}-jobs-off.png`), Buffer.from(s2.data, "base64"));
      await click('[data-testid="ai.agents.filters.toggle"]');
      await click('[data-testid="ai.agents.kind.job"]');
      await b.evalJs(`document.dispatchEvent(new KeyboardEvent("keydown", {key: "Escape", bubbles: true}))`); await sleep(400);
      const back = await js(`JSON.stringify({hidden: !!document.querySelector('[data-testid="ai.agents.filters.hidden"]'), open: !!document.querySelector('[data-testid="ai.agents.filters.body"]')})`);
      say(!back.hidden && !back.open, `${tag}: Jobs back on (nothing hidden), Escape closes the menu`, back);
    }
  } finally { await b.close(); }
  return failed;
}

// To-dos #2488 / #2331 ("Some screens don't have the % in the right place"): one top bar on every tab. At 390 and 320
// touch with the longest top bar (the plan's percent, Direct, the Claude menu, the gear, Search): each control at the
// same x and y on every tab, all on one row. To-do #2477: the Work tab's card head draws its chevron and "#n" as with
// a mouse (the gap between them at most 16 px; 15 with a mouse), at 390 touch, an iPad (1194 touch) and a desktop (1280 mouse).
// Pictures: topbar-<w>-<tab>.png and workrow-<w>-<touch|mouse>.png.
export const TOPBAR_MEASURE = `JSON.stringify((() => {
  const vis = e => !!e && getComputedStyle(e).display !== "none" && e.getClientRects().length > 0;
  const top = document.querySelector(".board > .top");
  const ctl = [...top.children].filter(e => e.matches("button, .chip") && vis(e) && !["absolute", "fixed"].includes(getComputedStyle(e).position))
    .map(e => { const x = e.getBoundingClientRect(); return {id: e.dataset.testid || e.id || e.className, x: Math.round(x.left), y: Math.round(x.top), w: Math.round(x.width)}; });
  return {tab: (document.querySelector(".tabs .tab.on") || {}).className || "", h: Math.round(top.getBoundingClientRect().height), ctl}; })())`;
export const WORKROW_MEASURE = `JSON.stringify((() => {
  const head = [...document.querySelectorAll(".pane.p-agents .ticket .ticket-line")].find(l => l.querySelector(".ticket-chev") && l.querySelector("button.ticket-link"));
  if (!head) return null;
  const glyph = head.querySelector(".ticket-chev .chev").getBoundingClientRect(), link = head.querySelector("button.ticket-link");
  const rg = document.createRange(); rg.selectNodeContents(link); const text = rg.getBoundingClientRect();
  const after = getComputedStyle(link, "::after"), chevAfter = getComputedStyle(head.querySelector(".ticket-chev"), "::after");
  return {gap: Math.round(text.left - glyph.right), link: link.textContent, linkW: Math.round(link.getBoundingClientRect().width), linkH: Math.round(link.getBoundingClientRect().height),
    linkArea: after.content === "none" ? Math.round(link.getBoundingClientRect().width) : Math.max(parseFloat(after.width) || 0, Math.round(link.getBoundingClientRect().width)),
    chevArea: Math.round(head.querySelector(".ticket-chev").getBoundingClientRect().width - (parseFloat(chevAfter.left) || 0) - (parseFloat(chevAfter.right) || 0))}; })())`;
async function topbarRun(port, out) {
  fs.mkdirSync(out, {recursive: true});
  const b = await launch(); const url = `http://127.0.0.1:${port}/board/`;
  let failed = 0;
  const say = (ok, what, got) => { if (!ok) failed++; console.log(`${ok ? "ok    " : "FAILED"} ${what}${ok ? "" : ": " + JSON.stringify(got)}`); };
  const shot = async name => { const r = await b.send("Page.captureScreenshot", {format: "png"}); fs.writeFileSync(path.join(out, name), Buffer.from(r.data, "base64")); };
  const js = async e => JSON.parse(await b.evalJs(e));
  let stageId = null;
  const open = async (w, h, touch) => {
    await b.send("Emulation.setDeviceMetricsOverride", {width: w, height: h, deviceScaleFactor: 2, mobile: touch});
    await b.send("Emulation.setTouchEmulationEnabled", {enabled: touch, maxTouchPoints: touch ? 5 : 1});
    await b.send("Emulation.setEmulatedMedia", {features: touch ? [{name: "pointer", value: "coarse"}, {name: "hover", value: "none"}] : [{name: "pointer", value: "fine"}, {name: "hover", value: "hover"}]});
    if (stageId) await b.send("Page.removeScriptToEvaluateOnNewDocument", {identifier: stageId});
    stageId = (await b.send("Page.addScriptToEvaluateOnNewDocument", {source: tidyStage("default", true)})).identifier;
    await b.send("Page.navigate", {url}); await sleep(3000);
  };
  const tab = async slug => { await b.evalJs(`(() => { const t = document.querySelector(".tabs .tab-${slug}"); if (t && !t.classList.contains("on")) t.click(); })()`); await sleep(900); };
  try {
    for (const [w, h] of [[390, 844], [320, 568]]) {
      await open(w, h, true);
      const slugs = await js(`JSON.stringify([...document.querySelectorAll(".tabs .tab")].map(t => ((t.className.match(/\\btab-([a-z]+)\\b/) || [])[1])).filter(Boolean))`);
      const seen = {};
      for (const slug of slugs) {
        await tab(slug);
        seen[slug] = await js(TOPBAR_MEASURE);
        await shot(`topbar-${w}-${slug}.png`);
        console.log(`       ${w} ${slug}: ${seen[slug].ctl.map(c => `${c.id}@${c.x}`).join(" ")}`);
      }
      const first = slugs[0], base = seen[first];
      say(slugs.length >= 4 && base.ctl.some(c => c.id === "board.planChip"), `${w}: ${slugs.length} tabs, the plan's percent on the bar`, {slugs, base});
      say(new Set(base.ctl.map(c => c.y)).size === 1, `${w} ${first}: the top bar's controls on one row`, base.ctl);
      for (const slug of slugs.slice(1)) {
        const a = JSON.stringify(base.ctl.map(c => [c.id, c.x, c.y])), z = JSON.stringify(seen[slug].ctl.map(c => [c.id, c.x, c.y]));
        say(a === z, `${w}: ${slug}'s top bar controls at the same x and y as ${first}'s`, a === z ? null : {[first]: base.ctl, [slug]: seen[slug].ctl});
      }
      for (const slug of slugs) {
        const c = seen[slug].ctl, pct = c.find(x => x.id === "board.planChip"), conn = c.find(x => x.id === "board.conn");
        if (pct && conn) say(conn.x - (pct.x + pct.w) <= 8, `${w} ${slug}: the percent sits with the right-hand group (${conn.x - (pct.x + pct.w)} px before Direct)`, {pct, conn});
      }
    }
    for (const [w, h, touch] of [[390, 844, true], [1194, 834, true], [1280, 900, false]]) {
      await open(w, h, touch); await tab("agents");
      const m = await js(WORKROW_MEASURE);
      await b.evalJs(`(() => { const t = document.querySelector(".pane.p-agents .ticket"); if (t) t.scrollIntoView({block: "start"}); })()`); await sleep(300);
      await shot(`workrow-${w}-${touch ? "touch" : "mouse"}.png`);
      const tag = `${w} ${touch ? "touch" : "mouse"}`;
      say(!!m && m.gap <= 16, `${tag}: the Work card's chevron to "${m && m.link}" ${m && m.gap} px (at most 16, as with a mouse)`, m);
      if (touch && m) say(m.linkH >= 44 && m.linkArea >= 44, `${tag}: "${m.link}" keeps a 44 px target (${m.linkArea} x ${m.linkH})`, m);
    }
  } finally { await b.close(); }
  return failed;
}

// To-do #2251 (#2244's keyboard-down steps): Chat on a phone with the keyboard down, as the app draws it: the longest
// top bar (the plan's percent, the connection chip, the Claude menu, the gear, Search), the app's Speak and Hands-free.
// At 320, 390 and 440 touch and each text size: the top bar is one row, Project and All / Starred share one row, the
// Hands-free button sits in the composer's row (no row of its own), every control 44 px and inside the window, and the
// messages get most of the screen. An iPad (1194 touch) and a desktop (1280 mouse) are measured and written to
// <out>/tidy-wide.json; with --baseline <file> they must match it (the layouts that must not change).
export const TIDY_PHONES = [[390, 740], [440, 850], [320, 490], [360, 640], [375, 667]];
const TIDY_PLAN = (now => ({windows: [{key: "seven_day", used: 100, resetsAt: now + 2 * 86400000}, {key: "five_hour", used: 100, resetsAt: now + 3600000}], at: now}))(Date.now());
const tidyStage = (size, quiet) => `(() => { const f = window.fetch.bind(window);
  window.fetch = async (...a) => { const r = await f(...a); if (!/\\/v1\\/status/.test(String(a[0] && a[0].url || a[0]))) return r;
    try { const j = await r.clone().json(); j.plan = ${JSON.stringify(TIDY_PLAN)}; j.aiState = "live"; if (${quiet}) j.notices = []; j.session = {clear: {ready: true}, restart: {ready: true}};
      return new Response(JSON.stringify(j), {status: r.status, headers: r.headers}); } catch { return r; } }; })();
  globalThis.nrNativeStandIn = {features: {handsFree: true}, postMessage() {}};
  try { localStorage.setItem("board.textSize", ${JSON.stringify(size)}); } catch {}`;
// the app's Speak (only the real app draws it; as the --composer run does)
const TIDY_SPEAK = `(() => { document.documentElement.classList.add("nr-app"); const row = document.querySelector(".compose-row"); if (row && !row.querySelector(".speak")) { const s = document.createElement("button"); s.className = "speak"; s.type = "button"; s.setAttribute("aria-label", "Speak"); s.dataset.testid = "ai.chat.speak"; s.textContent = "Speak"; row.insertBefore(s, row.querySelector(".send")); }
  // on a phone, where the app draws it: the clip, Speak, Hands-free, Send (Halogen's redraws can move a node it did not
  // make); a wide window is left as the baseline was measured
  if (innerWidth <= 500) [[".attach", 0], [".speak", 1], [".hf-round", 2], [".send", 3]].forEach(([k, o]) => { const e = row && row.querySelector(k); if (e) e.style.order = String(o); }); })()`;
export const TIDY_MEASURE = `JSON.stringify((() => {
  const vis = e => !!e && getComputedStyle(e).display !== "none" && e.getClientRects().length > 0;
  const r = e => { if (!vis(e)) return null; const x = e.getBoundingClientRect(); return {id: e.dataset.testid || e.className, x: Math.round(x.left), r: Math.round(x.right), y: Math.round(x.top), h: Math.round(x.height), w: Math.round(x.width), mid: Math.round(x.top + x.height / 2)}; };
  const q = s => r(document.querySelector(s));
  const top = document.querySelector(".board > .top");
  const ctl = [...top.children].filter(e => e.matches("button, .brand") && vis(e) && !["absolute", "fixed"].includes(getComputedStyle(e).position)).map(r);
  const tabs = [...document.querySelectorAll(".board > .tabs .tab")].filter(vis).map(r);
  return {vw: innerWidth, inner: innerHeight, log: q(".chatlog"), top: r(top), ctl, tabs, tabsNav: q(".board > .tabs"), project: q(".board > .tabs .proj-pick"),
    projectSelect: q(".board > .tabs .proj-select"), laneHead: q(".pane.p-chat .lane-head"),
    starAll: [...document.querySelectorAll('[data-testid$="chat.all"]')].filter(vis).map(r)[0] || null,
    starStarred: [...document.querySelectorAll('[data-testid$="chat.starred"]')].filter(vis).map(r)[0] || null,
    hfLine: q(".composer .hf-say, .composer .hf-off"), hf: q(".compose-row .hf-round"), composer: q(".chat .composer"), box: q("#composer"), attach: q(".compose-row .attach"),
    speak: q(".compose-row .speak"), send: q(".compose-row .send"), sideways: document.scrollingElement.scrollWidth - innerWidth}; })())`;
async function tidyRun(port, out, baseline) {
  fs.mkdirSync(out, {recursive: true});
  const b = await launch(); const url = `http://127.0.0.1:${port}/board/`;
  let failed = 0;
  const say = (ok, what, got) => { if (!ok) failed++; console.log(`${ok ? "ok    " : "FAILED"} ${what}${ok ? "" : ": " + JSON.stringify(got)}`); };
  const shot = async name => { const r = await b.send("Page.captureScreenshot", {format: "png"}); fs.writeFileSync(path.join(out, name), Buffer.from(r.data, "base64")); };
  const js = async e => JSON.parse(await b.evalJs(e));
  let stageId = null;
  const open = async (w, h, touch, size, quiet = true) => {
    await b.send("Emulation.setDeviceMetricsOverride", {width: w, height: h, deviceScaleFactor: 2, mobile: touch});
    await b.send("Emulation.setTouchEmulationEnabled", {enabled: touch, maxTouchPoints: touch ? 5 : 1});
    await b.send("Emulation.setEmulatedMedia", {features: touch ? [{name: "pointer", value: "coarse"}, {name: "hover", value: "none"}] : [{name: "pointer", value: "fine"}, {name: "hover", value: "hover"}]});
    if (stageId) await b.send("Page.removeScriptToEvaluateOnNewDocument", {identifier: stageId});
    stageId = (await b.send("Page.addScriptToEvaluateOnNewDocument", {source: tidyStage(size, quiet)})).identifier;
    await b.send("Page.navigate", {url}); await sleep(3000);
    await b.evalJs(`(() => { const t = document.querySelector(".tabs .tab-chat"); if (t && !t.classList.contains("on")) t.click(); })()`); await sleep(800);
    await b.evalJs(`window.dispatchEvent(new CustomEvent("nr-native", {detail: {kind: "road", road: "relay", host: ""}}))`); await sleep(400);
    await b.evalJs(TIDY_SPEAK); await sleep(300);
    // UI review round 1: where the chat opened (px short of its end) before anything scrolls it
    gapAtOpen = await js(`JSON.stringify((() => { const l = document.querySelector(".chatlog"); return l ? Math.round(l.scrollHeight - l.scrollTop - l.clientHeight) : null; })())`);
    await b.evalJs(`(() => { const l = document.querySelector(".chatlog"); if (l) l.scrollTop = l.scrollHeight; })()`); await sleep(300);
  };
  let gapAtOpen = null;
  const inside = (m, xs) => xs.filter(Boolean).every(c => c.x >= 0 && c.r <= m.vw + 1);
  try {
    for (const [w, h] of TIDY_PHONES) for (const size of ["default", "large", "huge"]) {
      await open(w, h, true, size);
      const m = await js(TIDY_MEASURE);
      const tag = `${w} touch ${size}`;
      await shot(`tidy-${w}-${size}.png`);
      const mids = m.ctl.map(c => c.mid);
      console.log(`       ${tag}: log ${m.log && m.log.h} of ${m.inner} px; top ${m.top.h}, tabs ${m.tabsNav && m.tabsNav.h}, lane head ${m.laneHead ? m.laneHead.h : 0}, Hands-free line ${m.hfLine ? m.hfLine.h : 0}, composer ${m.composer && m.composer.h}`);
      if (w <= 360 && size !== "default") {
        // to-do #2198's call: at 320 and the larger sizes the Claude menu starts a second row, so Search never wraps alone
        const first = Math.min(...mids), search = m.ctl.find(c => c.id === "board.search"), rest = m.ctl.filter(c => c.id !== "board.session");
        say(m.ctl.length >= 5 && !!search && Math.abs(search.mid - first) <= 6 && rest.every(c => Math.abs(c.mid - first) <= 6) && inside(m, m.ctl), `${tag}: the top bar's controls on the first row but the Claude menu (to-do #2198), all inside the window`, m.ctl);
      } else say(m.ctl.length >= 5 && Math.max(...mids) - Math.min(...mids) <= 6 && inside(m, m.ctl), `${tag}: the top bar is one row, every control inside the window`, m.ctl);
      // at 320 Huge the lane bar's tabs take a second row themselves: All / Starred may start a third
      const oneRow = !!m.project && !!m.starAll && Math.abs(m.project.mid - m.starAll.mid) <= 6;
      const bar = m.tabsNav && m.tabsNav.h, menuOk = !!m.projectSelect && m.projectSelect.w >= 60;
      say(menuOk && bar <= 100, `${tag}: the lane bar is two rows (${bar} px), the Project menu ${m.projectSelect && m.projectSelect.w} px wide`, {bar, select: m.projectSelect});
      say(!!m.project && !!m.starAll && !!m.starStarred && (oneRow || (w <= 360 && size === "huge")) && !m.laneHead && inside(m, [m.project, m.starAll, m.starStarred]) && m.starAll.h >= 44, `${tag}: Project and All / Starred ${oneRow ? "share one row" : "on the lane bar"}, 44 px, inside the window; the lane's own head row steps aside`, {project: m.project, all: m.starAll, starred: m.starStarred, laneHead: m.laneHead});
      say(!m.hfLine && !!m.hf && m.hf.h >= 44 && m.hf.w >= 44 && inside(m, [m.hf, m.attach, m.speak, m.send]), `${tag}: Hands-free is a 44 px button in the composer's row, no row of its own`, {line: m.hfLine, button: m.hf});
      say(m.sideways <= 0, `${tag}: no sideways scroll`, m.sideways);
      // reported, not checked: at 430-440 wide Chat opens 231 px short of its end on main too (UI review round 1; a follow-up)
      console.log(`       ${tag}: Chat opened ${gapAtOpen} px short of its newest message`);
      // 320 by 490 is a small phone with little height: the larger sizes leave less, still far more than before (55 / 20 / 20 px)
      const want = w >= 390 ? (size === "huge" ? 0.55 : 0.6) : w > 320 ? (size === "huge" ? 0.4 : 0.5) : ({default: 0.45, large: 0.25, huge: 0.15})[size];
      say(!!m.log && m.log.h >= m.inner * want, `${tag}: the messages get ${m.log && m.log.h} of ${m.inner} px (at least ${Math.round(want * 100)}%)`, m.log);
    }
    // Hands-free on: the same button, and one line of what the loop is doing
    await open(390, 740, true, "default");
    await b.evalJs(`(() => { const s = document.querySelector(".compose-row .hf-round"); if (s) s.click(); })()`); await sleep(600);
    const on = await js(TIDY_MEASURE);
    await shot("tidy-390-handsfree-on.png");
    say(!!on.hfLine && !!on.hf, `390 touch, Hands-free on: its button and one line of what it is doing`, {line: on.hfLine, button: on.hf});
    // UI review round 1: at 320 Huge the state line beside the switch was a tall column that pushed the box off screen
    await open(320, 490, true, "huge");
    await b.evalJs(`(() => { const s = document.querySelector(".compose-row .hf-round"); if (s) s.click(); })()`); await sleep(600);
    const small = await js(TIDY_MEASURE);
    await shot("tidy-320-huge-handsfree-on.png");
    const onScreen = [small.box, small.send].every(r => r && r.y >= 0 && r.y + r.h <= small.inner + 1);
    say(!!small.hfLine && onScreen, `320 touch Huge, Hands-free on: its line ${small.hfLine && small.hfLine.h} px, the box and Send still on screen`, {line: small.hfLine, box: small.box, send: small.send});
    const wide = {};
    for (const [w, h, touch, name] of [[1194, 834, true, "ipad"], [1280, 900, false, "desktop"]]) {
      await open(w, h, touch, "default", false); // as the baseline was measured: with the "Claude is not running" notice
      const m = await js(TIDY_MEASURE);
      await shot(`tidy-${name}.png`);
      wide[name] = {top: m.top, ctl: m.ctl, tabsNav: m.tabsNav, project: m.project, laneHead: m.laneHead, starAll: m.starAll, hfLine: m.hfLine, hf: m.hf, composer: m.composer, box: m.box, send: m.send, log: m.log};
      console.log(`       ${name}: top ${m.top.h}, lane head ${m.laneHead && m.laneHead.h}, Hands-free button ${m.hf && m.hf.h}, composer ${m.composer && m.composer.h}, log ${m.log && m.log.h}`);
      say(!m.hfLine && !!m.hf, `${name}: Hands-free is a button in the composer's row, no row of its own`, {line: m.hfLine, button: m.hf});
    }
    fs.writeFileSync(path.join(out, "tidy-wide.json"), JSON.stringify(wide, null, 1));
    if (baseline) {
      const before = JSON.parse(fs.readFileSync(baseline, "utf8"));
      for (const name of Object.keys(wide)) {
        const a = JSON.stringify(before[name]), z = JSON.stringify(wide[name]);
        say(a === z, `${name}: the same layout as the baseline (${baseline})`, a === z ? null : {before: before[name], now: wide[name]});
      }
    }
  } finally { await b.close(); }
  return failed;
}

  const STATE = `(() => { const box = document.getElementById("composer"); const h = s => { const e = document.querySelector(s); if (!e || getComputedStyle(e).display === "none") return 0; return Math.round(e.getBoundingClientRect().height); }; const send = document.querySelector('[data-testid="ai.chat.send"]').getBoundingClientRect(); const br = box.getBoundingClientRect(); return {inner: innerHeight, typing: document.documentElement.classList.contains("phone-typing"), focus: document.activeElement === box, log: h(".chatlog"), top: h(".board > .top"), tabs: h(".board > .tabs"), laneHead: h(".pane.p-chat .lane-head"), hf: h(".compose-row .hf-round"), boxH: Math.round(br.height), boxOn: br.top >= 0 && br.bottom <= innerHeight + 1, sendOn: send.top >= 0 && send.bottom <= innerHeight + 1 && send.height >= 44, scrolls: box.scrollHeight > box.clientHeight + 1 && getComputedStyle(box).overflowY === "auto", value: box.value}; })()`;

// To-do #2270: pictures from a phone on a slow link. Chat at 390 and 320 touch on a throttled link (slow 3G up, the
// given latency): two photos attached show how much of each is sent and the percent goes up; their tiles are square and
// the take-off a real 44 px button; a message sent while they go waits and goes once both are up, with both. A dropped
// upload (the link off for a while) waits and is tried again by itself: its line under the tray says why and when, with
// a 44 px Try now, and it goes up with no tap. A refused upload (413) says why in words he can read, with 44 px Try
// again and Take it off; Send says what to do; Try again goes. With --relay <mac port> (relay-dev.mjs) every upload goes
// in pieces through the relay, as the app's does (no 413 there: the relay answers for itself).
// a photo-like JPEG (a gradient, shapes, grain), made in the page: (w, h, seed) => File
export const UPLOAD_PHOTO = `async (w, h, seed) => {
  const c = document.createElement("canvas"); c.width = w; c.height = h; const g = c.getContext("2d");
  const gr = g.createLinearGradient(0, 0, c.width, c.height); gr.addColorStop(0, "hsl(" + seed * 70 + ", 60%, 45%)"); gr.addColorStop(1, "hsl(" + (seed * 70 + 140) + ", 50%, 25%)");
  g.fillStyle = gr; g.fillRect(0, 0, c.width, c.height);
  let s = seed * 9973 + 1; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 900; i++) { g.fillStyle = "hsla(" + Math.floor(rnd() * 360) + ", 55%, " + Math.floor(30 + rnd() * 50) + "%, 0.55)"; g.beginPath(); g.arc(rnd() * c.width, rnd() * c.height, 8 + rnd() * 120, 0, 7); g.fill(); }
  const im = g.getImageData(0, 0, c.width, c.height); for (let i = 0; i < im.data.length; i += 4) { const n = (rnd() - 0.5) * 36; im.data[i] += n; im.data[i + 1] += n; im.data[i + 2] += n; } g.putImageData(im, 0, 0);
  const blob = await new Promise(r => c.toBlob(r, "image/jpeg", 0.9));
  return new File([blob], "IMG_" + (1000 + seed) + ".jpg", {type: "image/jpeg"}); }`;
export const UPLOAD_TILES = `JSON.stringify([...document.querySelectorAll(".shot-tray .shot")].map(t => { const r = t.getBoundingClientRect(), x = t.querySelector(".shot-remove").getBoundingClientRect(), s = t.querySelector(".shot-words"), bar = t.querySelector(".shot-bar"); return {w: Math.round(r.width), h: Math.round(r.height), xw: Math.round(x.width), xh: Math.round(x.height), xIn: x.left >= r.left - 1 && x.right <= r.right + 1 && x.top >= r.top - 1, words: s ? s.textContent : "", clipped: s ? s.scrollWidth > s.clientWidth + 1 : false, bar: bar ? Number(bar.getAttribute("value")) : -1, cls: t.className}; }))`;
export const UPLOAD_TROUBLE = `JSON.stringify([...document.querySelectorAll(".shot-trouble")].map(t => { const r = t.getBoundingClientRect(), w = t.querySelector(".trouble-words"), cs = getComputedStyle(w); return {words: w.textContent, size: parseFloat(cs.fontSize), inside: r.left >= 0 && r.right <= innerWidth + 1, buttons: [...t.querySelectorAll("button")].map(b => { const q = b.getBoundingClientRect(); return {label: b.textContent, w: Math.round(q.width), h: Math.round(q.height)}; })}; }))`;
async function uploadsRun(port, out, mac = 0) {
  fs.mkdirSync(out, {recursive: true});
  const b = await launch(); const url = `http://127.0.0.1:${port}/board/`;
  let failed = 0;
  const say = (ok, what, got) => { if (!ok) failed++; console.log(`${ok ? "ok    " : "FAILED"} ${what}${ok ? "" : ": " + JSON.stringify(got)}`); };
  const shot = async name => { const r = await b.send("Page.captureScreenshot", {format: "png"}); fs.writeFileSync(path.join(out, name), Buffer.from(r.data, "base64")); };
  const js = async e => JSON.parse(await b.evalJs(`JSON.stringify(${e})`));
  const tiles = async () => JSON.parse(await b.evalJs(UPLOAD_TILES));
  const trouble = async () => JSON.parse(await b.evalJs(UPLOAD_TROUBLE));
  const tap = async sel => { const at = await js(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; e.scrollIntoView({block: "nearest"}); const r = e.getBoundingClientRect(); return {x: r.left + r.width / 2, y: r.top + r.height / 2}; })()`); if (!at) return false; await b.send("Input.dispatchTouchEvent", {type: "touchStart", touchPoints: [at]}); await b.send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []}); await sleep(200); return true; };
  const until = async (what, e, ms) => { const end = Date.now() + ms; for (;;) { const v = await js(e); if (v) return v; if (Date.now() > end) return null; await sleep(250); } };
  const attach = async seeds => b.evalJs(`(async () => { const photo = ${UPLOAD_PHOTO}, fs = []; for (const s of ${JSON.stringify(seeds)}) fs.push(await photo(3024, 4032, s)); const dt = new DataTransfer(); for (const f of fs) dt.items.add(f); const i = document.querySelector('[data-testid="ai.chat.attach.input"]'); i.files = dt.files; i.dispatchEvent(new Event("change", {bubbles: true})); return fs.map(f => f.size); })()`);
  // slow 3G (50 KB/s each way, the given latency), off (offline), or 0: no throttling (the page loads at full speed)
  const link = (latency, offline = false) => b.send("Network.emulateNetworkConditions", latency || offline ? {offline, latency, downloadThroughput: 50000, uploadThroughput: 50000} : {offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1});
  const latency = mac ? 150 : 400; // through the relay every piece is its own request: 400 ms each would take minutes a picture
  try {
    await b.send("Network.enable");
    await b.send("Emulation.setTouchEmulationEnabled", {enabled: true, maxTouchPoints: 5});
    if (mac) {
      const at = await pairRelay(b, port, mac);
      say(/\?link=/.test(at), `paired with the Mac bridge (${mac}) through the relay (${at})`, at);
    }
    const home = mac ? await js("location.href") : url;
    for (const [w, h] of [[390, 844], [320, 568]]) {
      await b.send("Emulation.setDeviceMetricsOverride", {width: w, height: h, deviceScaleFactor: 2, mobile: true});
      await link(0);
      await b.send("Page.navigate", {url: home}); await sleep(3000);
      // Chat on screen (the phone shows one lane at a time)
      // the phone opens on Work once it is connected (to-do #2010): then Chat, by its tab
      await until("connected", `!/Connecting/.test(document.body.innerText)`, 20000); await sleep(1000);
      const chatOn = `(() => { const c = document.getElementById("composer"); if (!c || !c.offsetParent) return false; const r = c.getBoundingClientRect(); return r.width > 0 && r.left >= 0 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1; })()`;
      if (!(await js(chatOn))) { await tap(".tabs .tab-chat"); await until("Chat", chatOn, 8000); }
      await sleep(800);
      await b.evalJs(`(() => { const x = document.querySelector("#composer"); x.focus(); document.execCommand("selectAll"); document.execCommand("delete"); x.blur(); })()`);
      // 1. two photos on a slow link: each says how much is sent, and it goes up
      await link(latency);
      const sizes = await attach([w, w + 1]);
      console.log(`       ${w}: attached two photos of ${sizes.map(s => Math.round(s / 1024) + " KB").join(" and ")} (slow 3G up, ${latency} ms)`);
      const seen = [[], []];
      let mid = false, asked = false;
      for (let i = 0; i < 600; i++) {
        const t = await tiles();
        t.forEach((x, k) => { const m = /^(\d+)%$/.exec(x.words); if (m && seen[k]) seen[k].push(+m[1]); });
        if (!mid && t.some(x => /^([1-9]\d?)%$/.test(x.words) && +x.words.slice(0, -1) >= 5)) { mid = true; await shot(`up-${w}-1-progress.png`); say(t.every(x => x.w >= 94 && x.w <= 100 && x.h >= 94 && x.h <= 100), `${w}: each tile is square (${t.map(x => x.w + "x" + x.h).join(", ")})`, t); say(t.every(x => x.xw >= 44 && x.xh >= 44 && x.xIn), `${w}: each take-off is a real 44 px button inside its tile`, t); say(t.every(x => !x.clipped), `${w}: the tile's words fit (${t.map(x => x.words).join(", ")})`, t); }
        if (mid && !asked && seen.every(s => s.length)) {
          asked = true;
          // 2. Send while they go: the message waits for them
          await b.evalJs(`(() => { const x = document.querySelector("#composer"); x.focus(); document.execCommand("insertText", false, "two photos from ${w}"); })()`); await sleep(150);
          await tap('[data-testid="ai.chat.send"]');
          const note = await js(`((document.querySelector('[data-testid="ai.chat.sendNote"]') || {}).textContent || "")`);
          say(/once the upload/.test(note), `${w}: Send while they upload: "${note}"`, note);
          const label = await js(`document.querySelector('[data-testid="ai.chat.send"]').textContent`);
          say(label === "Waiting…", `${w}: Send itself says it waits ("${label}")`, label);
          await shot(`up-${w}-2-waits.png`);
        }
        if (t.length === 0) break;
        await sleep(300);
      }
      // it goes up as it is sent; a try again (the relay busy, a drop) starts it from 0 again, never stuck or backwards otherwise
      const restarts = seen.map(s => s.filter((v, k) => k > 0 && v < s[k - 1]).length);
      const rising = seen.map((s, k) => s.length >= 2 && s[s.length - 1] >= 90 && restarts[k] <= 2);
      say(rising.every(Boolean), `${w}: each picture's percent went up as it was sent (${seen.map((s, k) => s.length ? s[0] + "%..." + s[s.length - 1] + "%" + (restarts[k] ? " after " + restarts[k] + " try again" : "") : "none").join(", ")})`, seen);
      // his bubble (the thread's, with both thumbnails) or, while it is still on its way, the pending one ("2 attachments")
      const sent = await until("the message", `(() => { const m = [...document.querySelectorAll("[data-testid^='ai.chat.']")].filter(e => /^ai\\.chat\\.(msg|pending)\\.[0-9]+$/.test(e.dataset.testid || "")).filter(e => (e.textContent || "").includes("two photos from ${w}")).pop(); if (!m) return null; const pics = m.querySelectorAll(".pics img, .pics .pic, .pics > *").length; return (pics === 2 || /2 attachments/.test(m.textContent)) ? {pics, text: m.textContent.slice(0, 80)} : null; })()`, 30000);
      say(!!sent, `${w}: the message went once both were up, with both pictures (${JSON.stringify(sent)})`, sent);
      await shot(`up-${w}-3-sent.png`);
      // 3. a dropped upload: the link off for a while; it waits, says why and when, and goes up by itself
      await attach([w + 2]);
      await until("progress", `[...document.querySelectorAll(".shot-words")].some(e => /%$/.test(e.textContent))`, 60000);
      await link(latency, true); // off
      // a dropped link: the upload stops moving (nothing sent for 45 s ends it), then each try fails at once and waits
      const waiting = await until("waiting", `!!document.querySelector(".shot.waiting")`, 150000);
      if (!waiting) console.log("       no wait seen; the tray: " + JSON.stringify(await tiles()));
      await sleep(300);
      const tr = await trouble();
      say(!!waiting && tr.length === 1 && /not uploaded yet: .*Trying again in \d+ s\./.test(tr[0].words), `${w}: dropped: it waits and says why and when ("${tr[0] && tr[0].words}")`, tr);
      say(tr.length === 1 && tr[0].size >= 13 && tr[0].inside, `${w}: the line is readable (${tr[0] && tr[0].size} px) and inside the screen`, tr);
      say(tr.length === 1 && tr[0].buttons.length === 1 && tr[0].buttons.every(x => x.h >= 44 && x.w >= 44) && tr[0].buttons[0].label === "Try now", `${w}: one line, its Try now 44 px (the tile's ✕ takes it off) (${tr[0] && tr[0].buttons.map(x => x.label + " " + x.w + "x" + x.h).join(", ")})`, tr);
      await shot(`up-${w}-4-dropped.png`);
      await link(latency); // back: no tap
      const up = await until("up again", `document.querySelectorAll(".shot-tray .shot").length === 1 && !document.querySelector(".shot-state") && !document.querySelector(".shot-trouble")`, mac ? 240000 : 120000);
      say(!!up, `${w}: back on the link, it went up by itself (no tap)`, up);
      await shot(`up-${w}-5-recovered.png`);
      // taking a picture off while a send waits stops the send: the words stay in the box (UI review 3)
      await attach([w + 4]);
      await until("second uploading", `document.querySelectorAll(".shot-tray .shot").length === 2`, 30000);
      await b.evalJs(`(() => { const x = document.querySelector("#composer"); x.focus(); document.execCommand("insertText", false, "keep me ${w}"); })()`); await sleep(150);
      await tap('[data-testid="ai.chat.send"]'); await sleep(300);
      await tap('.shot-tray .shot:last-child [data-testid$=".remove"]'); await sleep(2500);
      const kept = await js(`({box: document.querySelector("#composer").value, sent: [...document.querySelectorAll("[data-testid^='ai.chat.msg.'], [data-testid^='ai.chat.pending.']")].some(e => e.textContent.includes("keep me ${w}")), note: !!document.querySelector('[data-testid="ai.chat.sendNote"]')})`);
      say(kept && kept.box === "keep me " + w && !kept.sent && !kept.note, `${w}: a picture taken off while Send waits: nothing goes, the words stay in the box`, kept);
      await b.evalJs(`(() => { const x = document.querySelector("#composer"); x.focus(); x.select(); document.execCommand("delete"); })()`);
      for (let k = 0; k < 3 && await js(`!!document.querySelector('.shot-tray [data-testid$=".remove"]')`); k++) { await tap('.shot-tray [data-testid$=".remove"]'); await sleep(300); }
      // 4. refused (the bridge's address only): why in words, Try again and Take it off, Send says what to do
      if (!mac) {
        await link(0);
        await b.send("Fetch.enable", {patterns: [{urlPattern: "*v1/shot*", requestStage: "Request"}]});
        let refuse = true;
        const answer = setInterval(() => { for (const e of b.events.splice(0)) if (e.method === "Fetch.requestPaused") { const id = e.params.requestId; (refuse ? b.send("Fetch.fulfillRequest", {requestId: id, responseCode: 413, responseHeaders: [{name: "content-type", value: "application/json"}], body: Buffer.from(JSON.stringify({error: {message: "that picture is too big for this bridge"}})).toString("base64")}) : b.send("Fetch.continueRequest", {requestId: id})).catch(() => {}); } }, 50);
        await attach([w + 3]);
        await until("failed", `!!document.querySelector(".shot.failed")`, 30000);
        const tf = await trouble();
        say(tf.length === 1 && /^⚠ Couldn't upload this picture: that picture is too big for this bridge\.$/.test(tf[0].words), `${w}: refused: "${tf[0] && tf[0].words}"`, tf);
        say(tf.length === 1 && tf[0].buttons.map(x => x.label).join(",") === "Try again,Take it off" && tf[0].buttons.every(x => x.h >= 44), `${w}: Try again and Take it off, 44 px (${tf[0] && tf[0].buttons.map(x => x.label + " " + x.w + "x" + x.h).join(", ")})`, tf);
        await b.evalJs(`(() => { const x = document.querySelector("#composer"); x.focus(); document.execCommand("insertText", false, "refused at ${w}"); })()`);
        await tap('[data-testid="ai.chat.send"]'); await sleep(300);
        const why = await js(`(() => { const e = document.querySelector('[data-testid="ai.chat.notSent"]'); if (!e) return null; return {text: e.textContent, retry: !!e.querySelector(".retry")}; })()`);
        say(!!why && /Press Try again under the pictures, or take it off/.test(why.text) && !why.retry, `${w}: Send says what to do ("${why && why.text}"), with no Retry of its own (the picture's line has Try again)`, why);
        await shot(`up-${w}-6-refused.png`);
        // UI review 2: a Try again refused again says why again, and Send is Send (never "Waiting…" with nothing going)
        await tap('.shot-trouble [data-testid$=".retry"]'); await sleep(500);
        await until("failed again", `!!document.querySelector(".shot.failed")`, 30000); await sleep(300);
        const again = await js(`({why: !!document.querySelector('[data-testid="ai.chat.notSent"]'), send: document.querySelector('[data-testid="ai.chat.send"]').textContent})`);
        say(again && again.why && again.send === "Send", `${w}: refused again: "Not sent" is back and Send reads "${again && again.send}"`, again);
        refuse = false;
        await tap('.shot-trouble [data-testid$=".retry"]');
        const ok = await until("sent after Try again", `!document.querySelector(".shot-trouble") && document.querySelectorAll(".shot-tray .shot").length === 0 && [...document.querySelectorAll("[data-testid^='ai.chat.msg.'], [data-testid^='ai.chat.pending.']")].some(e => e.textContent.includes("refused at ${w}"))`, 30000);
        say(!!ok, `${w}: Try again uploaded it, and the message he had pressed Send for went by itself`, ok);
        say(!(await js(`!!document.querySelector('[data-testid="ai.chat.notSent"]')`)), `${w}: the "not uploaded" line went with it`, null);
        clearInterval(answer);
        await b.send("Fetch.disable");
        await sleep(1500);
        await shot(`up-${w}-7-tried-again.png`);
      }
    }
  } finally { await b.close(); }
  console.log(failed ? `${failed} FAILED` : "all ok");
  return failed;
}

// ---------------------------------------------------------------- story #512: the camera button, its sheet and its sending
// The app's half is a stand-in: the page asks {op: "capture"}, this run takes the browser's own picture of the page and
// answers with the `nr-native` event, as BoardShell does.
async function captureRun(port, out) {
  fs.mkdirSync(out, {recursive: true});
  const b = await launch(); const url = `http://127.0.0.1:${port}/board/`;
  let failed = 0, stageId = null, mode = "go", uploads = 0, key = "", fresh = true;
  const say = (ok, what, got) => { if (!ok) failed++; console.log(`${ok ? "ok    " : "FAILED"} ${what}${ok ? "" : ": " + JSON.stringify(got)}`); };
  const png = async name => { const r = await b.send("Page.captureScreenshot", {format: "png"}); fs.writeFileSync(path.join(out, name), Buffer.from(r.data, "base64")); };
  const js = async e => JSON.parse(await b.evalJs(`JSON.stringify(${e})`));
  const q = id => `document.querySelector('[data-testid="${id}"]')`;
  const until = async (e, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(80)) if (await b.evalJs(`!!(${e})`)) return true; return false; };
  const click = id => b.evalJs(`${q(id)}.click()`);
  const tab = async slug => { await b.evalJs(`(() => { const t = document.querySelector(".tabs .tab-${slug}"); if (t && !t.matches(".on, .sel")) t.click(); })()`); await sleep(500); };
  // the uploads and the sends go through here: "go", "drop" (the road fails), "hold" (never answered), "refuse" (the bridge says no to the message)
  await b.send("Fetch.enable", {patterns: [{urlPattern: "*/v1/shot"}, {urlPattern: "*/v1/terminal"}]});
  let served = 0, alive = true;
  const serve = async () => {
    while (alive) {
      for (; served < b.events.length; served++) {
        const e = b.events[served]; if (e.method !== "Fetch.requestPaused") continue;
        const {requestId, request} = e.params, up = request.url.endsWith("/v1/shot"), post = request.method === "POST";
        if (up && post) uploads++;
        key = request.headers["x-board-key"] || request.headers["X-Board-Key"] || key;
        const go = up ? mode : mode === "refuse" && post ? "refuse" : "go";
        try {
          if (go === "drop") await b.send("Fetch.failRequest", {requestId, errorReason: "ConnectionFailed"});
          else if (go === "refuse" && !up) await b.send("Fetch.fulfillRequest", {requestId, responseCode: 400, responseHeaders: [{name: "Content-Type", value: "application/json"}], body: Buffer.from(JSON.stringify({error: {message: "the bridge did not take it"}})).toString("base64")});
          else if (go !== "hold") await b.send("Fetch.continueRequest", {requestId});
        } catch {} // the page went on
      }
      await sleep(40);
    }
  };
  const serving = serve();
  const open = async (w, h, touch, size = "default", camera = true, scale = 2) => {
    await b.send("Emulation.setDeviceMetricsOverride", {width: w, height: h, deviceScaleFactor: scale, mobile: touch});
    await b.send("Emulation.setTouchEmulationEnabled", {enabled: touch, maxTouchPoints: touch ? 5 : 1});
    await b.send("Emulation.setEmulatedMedia", {features: touch ? [{name: "pointer", value: "coarse"}, {name: "hover", value: "none"}] : [{name: "pointer", value: "fine"}, {name: "hover", value: "hover"}]});
    if (stageId) await b.send("Page.removeScriptToEvaluateOnNewDocument", {identifier: stageId});
    stageId = (await b.send("Page.addScriptToEvaluateOnNewDocument", {source: `try { ${fresh ? "localStorage.clear(); " : ""}localStorage.setItem("board.textSize", ${JSON.stringify(size)}); } catch {}
      ${camera === null ? "" : camera ? `globalThis.asked = 0; globalThis.nrNativeStandIn = {features: {capture: true}, postMessage(m) { if (m.op === "capture") globalThis.asked++; }};` : "globalThis.nrNativeShell = true;"}`})).identifier;
    await b.send("Page.navigate", {url}); await until(`document.querySelector(".tabs .tab")`); await sleep(1500);
  };
  const answer = async (picture = true) => {
    await until("globalThis.asked > 0", 3000); await b.evalJs("globalThis.asked = 0");
    const r = picture ? await b.send("Page.captureScreenshot", {format: "jpeg", quality: 80}) : null;
    await b.evalJs(`window.dispatchEvent(new CustomEvent("nr-native", {detail: {kind: "capture", picture: ${r ? JSON.stringify({mime: "image/jpeg", base64: r.data}) : "null"}}}))`);
  };
  const take = async () => { await click("board.capture"); await answer(); return until(q("board.captureSheet")); };
  const note = t => b.evalJs(`(() => { const n = ${q("board.capture.note")}; n.value = ${JSON.stringify(t)}; n.dispatchEvent(new Event("input", {bubbles: true})); })()`);
  const line = () => js(`(() => { const e = ${q("board.captureLine")}; return e ? e.innerText.replace(/\\s+/g, " ") : ""; })()`);
  const sent = async words => (JSON.parse(await b.evalJs(`fetch("../v1/board/thread", {headers: {"x-board-key": ${JSON.stringify(key)}}}).then(r => r.text())`)).rows ?? []).filter(r => (r.text || "").startsWith(words + "\n(shot from:")) ?? [];
  const ROW = `(() => {
    const bar = document.querySelector(".tabs"), btn = document.querySelector(".capture-btn"), r = e => { const x = e.getBoundingClientRect(); return {x: x.left, y: x.top, w: x.width, h: x.height, r: x.right, b: x.bottom}; };
    const shown = btn && btn.getClientRects().length > 0, strip = document.querySelector(".tab-strip");
    const covered = [...document.querySelectorAll(".tabs .tab")].filter(t => { t.scrollIntoView({inline: "nearest", block: "nearest"}); const x = t.getBoundingClientRect(); return [.1, .5, .9].some(k => { const at = document.elementFromPoint(x.left + x.width * k, x.top + x.height / 2); return !(at && t.contains(at)); }); }).map(t => t.innerText);
    if (strip) strip.scrollLeft = 0; bar.scrollLeft = 0;
    return {bar: r(bar), top: r(document.querySelector(".top")).h, btn: shown ? r(btn) : null, covered, page: document.documentElement.scrollWidth - innerWidth};
  })()`;
  try {
    const sizes = [[320, 568, true], [390, 844, true], [820, 1180, true], [1194, 834, true], [1366, 1024, true], [1280, 900, false]];
    for (const size of ["default", "huge"]) for (const [w, h, touch] of sizes) {
      const tag = `${w} ${touch ? "touch" : "mouse"} ${size}`, phone = touch && w <= 500, before = {};
      await open(w, h, touch, size, false);
      for (const t of ["chat", "agents", "todos"]) { await tab(t); before[t] = await js(ROW); }
      say(Object.values(before).every(m => !m.btn), `${tag}: no button where nothing takes a picture (the old Mac window; an older app: CaptureSpec)`, before);
      await open(w, h, touch, size);
      for (const t of ["chat", "agents", "todos"]) {
        await tab(t);
        const m = await js(ROW), was = before[t];
        say(!!m.btn && m.btn.r <= w && m.btn.r > w - 30 && m.btn.y >= m.bar.y && m.btn.b <= m.bar.b && (touch ? m.btn.w >= 44 && m.btn.h >= 44 : m.btn.h >= 36), `${tag} ${t}: the button at the row's right end, inside it${touch ? ", 44 px" : ""}`, m);
        const oneRow = was.bar.h <= 60 ? m.bar.h <= Math.max(was.bar.h, touch ? 58 : 48) : m.bar.h <= was.bar.h;
        say(oneRow && m.top === was.top, `${tag} ${t}: no new row (the tab row ${was.bar.h} to ${m.bar.h} px, the top bar ${m.top})`, {m, was});
        say(m.covered.length === 0 && m.page <= 0, `${tag} ${t}: every tab can be reached, nothing runs off the page`, m);
      }
      await tab("agents"); await png(`capture-row-${w}-${size}.png`);
      say(await take(), `${tag}: one tap opens the sheet`);
      await sleep(250);
      const s = await js(`(() => { const r = id => { const x = document.querySelector('[data-testid="' + id + '"]').getBoundingClientRect(); return {y: x.top, b: x.bottom, x: x.left, r: x.right, h: x.height}; }; const im = document.querySelector(".capture-pic img"), i = im.getBoundingClientRect(); return {send: r("board.capture.send"), cancel: r("board.capture.cancel"), pic: r("board.capture.picture"), img: {w: i.width, h: i.height, y: i.top, b: i.bottom, k: im.naturalWidth / im.naturalHeight}, from: ${q("board.capture.from")}.innerText, focus: document.activeElement.id}; })()`);
      say(s.send.b <= h && s.send.y >= 0 && s.send.r <= w && s.cancel.x >= 0 && s.send.h >= (touch ? 44 : 36), `${tag}: Send and Cancel on screen`, s);
      say(Math.abs(s.img.w / s.img.h - s.img.k) < 0.03 && s.img.y >= s.pic.y - 1 && s.img.b <= s.pic.b + 1 && s.img.h > 60, `${tag}: the whole picture shown (${Math.round(s.img.w)} by ${Math.round(s.img.h)})`, s);
      say(s.focus === (touch ? "capture-title" : "capture-note"), `${tag}: the focus in the ${touch ? "sheet, no keyboard" : "note"}`, s.focus);
      say(/^From: .*Work, Now/.test(s.from), `${tag}: ${s.from}`, s.from);
      await png(`capture-sheet-${w}-${size}.png`);
      if (phone) { // over the keyboard: what it leaves is --vvh (Utils/Keyboard.js)
        const left = h > 600 ? 400 : 290;
        await b.evalJs(`document.documentElement.style.setProperty("--vvh", "${left}px")`); await sleep(200);
        const k = await js(`(() => { const r = id => { const x = document.querySelector('[data-testid="' + id + '"]').getBoundingClientRect(); return {y: x.top, b: x.bottom}; }; return {send: r("board.capture.send"), note: r("board.capture.note")}; })()`);
        say(k.send.b <= left && k.note.y >= 0 && k.note.b <= k.send.y, `${tag}: with the keyboard up (${left} px left) the note and Send are on screen`, k);
        await png(`capture-keyboard-${w}-${size}.png`);
        await b.evalJs(`document.documentElement.style.removeProperty("--vvh")`);
      }
      await click("board.capture.cancel");
      say(await until(`!${q("board.captureSheet")}`, 2000) && uploads === 0, `${tag}: Cancel closes it, nothing uploaded`, uploads);
    }

    await open(1280, 900, false, "default", null);
    say(await js(`!!document.querySelector(".capture-btn")`), "a plain browser has the button too (--capture-web)");
    fresh = false; // from here on what the page keeps stays over a reload
    await open(390, 844, true); mode = "go";
    await tab("chat");
    // the message box is empty: with words in it the screenshot joins them and there is no sheet (shot-joins.mjs, to-do #3266)
    await tab("agents");
    const W1 = "the chip is cut off " + Date.now();
    await take(); await note(W1); await click("board.capture.send");
    say(await until(`!${q("board.captureSheet")}`, 1000), "Send closes the sheet at once");
    say(await until(`/^Sent to Claude/.test((${q("board.captureLine.text")} || {}).innerText || "")`), "the line says Sent to Claude", await line());
    await png("capture-sent-390.png");
    let rows = await sent(W1);
    say(rows.length === 1 && /\n\(shot from: Work, Now; 390 by 844\)\n\(screenshot: \/.*\.jpg\)$/.test(rows[0].text) && !rows[0].replyTo, "one message with the note, the place and the picture", rows);
    await click("board.captureLine.act"); await sleep(1200);
    const chat = await js(`(() => { const m = [...document.querySelectorAll(".bubble.mine:not(.pending)")].pop(); return {draft: localStorage.getItem("board.draft"), tray: document.querySelectorAll(".shot-tray .shot").length, text: m.innerText, pics: m.querySelectorAll(".pic img").length}; })()`);
    say(!chat.draft && chat.tray === 0, "the message box and the tray are as they were", chat);
    say(chat.pics === 1 && chat.text.includes("From Work, Now") && !chat.text.includes("shot from"), "Chat shows the picture and From Work, Now", chat);
    await png("capture-chat-390.png");

    await tab("agents"); mode = "drop";
    const W2 = "a dropped road " + Date.now();
    await take(); await note(W2); await click("board.capture.send");
    const foot = () => js(`(() => { const l = document.getElementById("capture-line"); return l && getComputedStyle(l).visibility === "visible" ? Math.round(l.getBoundingClientRect().bottom) : 0; })()`);
    await sleep(150); const at0 = await foot();
    say(await until(`/^Screenshot not sent yet, but kept: .*Trying again in/.test((${q("board.captureLine.text")} || {}).innerText || "")`), "the road fails: Not sent yet, with why", await line());
    say(await js(`${q("board.capture")}.disabled && /still being sent/.test(${q("board.capture")}.title)`), "the button is disabled and says why");
    await sleep(700); await png("capture-failed-390.png");
    const hit = await js(`(() => { const l = document.getElementById("capture-line"), r = l.getBoundingClientRect(); return {in: r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, small: [...l.querySelectorAll("button")].filter(x => x.getBoundingClientRect().height < 44).length, vis: getComputedStyle(l).visibility}; })()`);
    const at1 = await foot(); say(at1 > 0 && (at0 === 0 || at0 === at1), "it stays in its place when the words change", {at0, at1});
    say(hit.in && !hit.small && hit.vis === "visible", "the line is on screen, its buttons 44 px", hit);
    // a reload before it is up: it goes on by itself, once
    mode = "hold"; await click("board.captureLine.act"); await sleep(600);
    mode = "go"; await b.send("Page.reload", {}); 
    say(await until(`/^Sent to Claude/.test((${q("board.captureLine.text")} || {}).innerText || "")`, 15000), "a reload half way: it is sent all the same", await line());
    await sleep(1500); rows = await sent(W2);
    say(rows.length === 1, "and once", rows);
    say(await js(`localStorage.getItem("board.capture") === null`), "nothing of it is kept after that");

    await tab("agents"); mode = "refuse";
    const W3 = "a refusal " + Date.now();
    await take(); await note(W3); await click("board.capture.send");
    say(await until(`/^Screenshot not sent, but kept: /.test((${q("board.captureLine.text")} || {}).innerText || "")`), "the bridge says no: the line keeps it", await line());
    await png("capture-refused-390.png");
    say(await js(`!localStorage.getItem("board.draft")`), "and its words never go into the message box");
    mode = "go"; await click("board.captureLine.act");
    say(await until(`/^Sent to Claude/.test((${q("board.captureLine.text")} || {}).innerText || "")`), "Try again sends it", await line());
    rows = await sent(W3); say(rows.length === 1, "once", rows);

    mode = "drop"; await take(); await click("board.capture.send"); await until(q("board.captureLine.discard")); const n = uploads;
    await click("board.captureLine.discard"); await sleep(2600);
    say(await js(`!${q("board.captureLine")} && !${q("board.capture")}.disabled && localStorage.getItem("board.capture") === null`) && uploads <= n + 1, "Discard lets it go");

    await click("board.capture"); await answer(false);
    say(await until(`/^Couldn't take the picture/.test((${q("board.captureLine.text")} || {}).innerText || "")`) && await js(`!${q("board.captureSheet")}`), "the app took none: it says so, no sheet, no wrong picture", await line());

    // the line at its tallest and at its shortest: one place, off everything that can be pressed, links too
    const spot = () => js(`(() => { const l = document.getElementById("capture-line"); if (!l || getComputedStyle(l).visibility !== "visible") return null;
      const r = l.getBoundingClientRect(), hit = []; l.style.pointerEvents = "none";
      for (const e of document.querySelectorAll("a[href], button, input, select, textarea, summary, [role=button], [tabindex='0']")) { if (l.contains(e)) continue; const q = e.getBoundingClientRect(); const w = Math.min(q.right, r.right) - Math.max(q.left, r.left), h = Math.min(q.bottom, r.bottom) - Math.max(q.top, r.top);
        if (w > 0 && h > 0) { const at = document.elementFromPoint(Math.max(q.left, r.left) + w / 2, Math.max(q.top, r.top) + h / 2); if (at && e.contains(at)) hit.push(e.innerText.slice(0, 30)); } }
      l.style.pointerEvents = ""; return {clear: document.querySelector(".board").getBoundingClientRect().bottom <= r.top + 1, b: Math.round(r.bottom), h: Math.round(r.height), hit}; })()`);
    for (const [w, h, touch, size] of [[390, 844, true, "huge"], [320, 568, true, "huge"], [820, 1180, true, "huge"], [1366, 1024, true, "default"], [1366, 1024, true, "huge"], [1280, 900, false, "default"]]) {
      const tag = `${w} ${size}`; mode = "hold"; await open(w, h, touch, size); await tab("agents"); await take(); await click("board.capture.send");
      await until(`document.getElementById("capture-line")`); await sleep(400); const a = await spot(); await png(`capture-line-going-${w}-${size}.png`);
      mode = "drop"; await click("board.captureLine.discard").catch(() => {}); await b.send("Page.reload", {}); await until(`/Trying again in/.test((${q("board.captureLine.text")} || {}).innerText || "")`, 12000); await sleep(700);
      const c = await spot(); await png(`capture-line-failed-${w}-${size}.png`);
      mode = "go"; await click("board.captureLine.act"); await until(`/^Sent to Claude/.test((${q("board.captureLine.text")} || {}).innerText || "")`); await sleep(300); const d = await spot();
      say(a && c && d && a.b === c.b && c.b === d.b, `${tag}: Sending, not sent yet and Sent in one place (${a && a.b}, ${c && c.b}, ${d && d.b})`, {a, c, d});
      say(![a, c, d].some(x => !x || !x.clear || x.hit.length), `${tag}: over no button and no link`, {a, c, d});
    }

    mode = "go"; await open(1366, 1024, true); await take(); await sleep(300);
    await b.evalJs(`${q("board.capture.picture")}.click()`); say(await until(q("board.picViewer.img"), 2000), "a tap on the picture opens it whole");
    await b.send("Input.dispatchKeyEvent", {type: "keyDown", key: "Escape", code: "Escape"}); await sleep(200);
    say(await js(`!${q("board.picViewer")} && !!${q("board.captureSheet")}`), "Escape closes the picture first");
    await b.send("Input.dispatchKeyEvent", {type: "keyDown", key: "Escape", code: "Escape"}); await sleep(200);
    say(await js(`!${q("board.captureSheet")}`), "then the sheet");
    const bad = b.events.filter(e => e.method === "Runtime.exceptionThrown");
    say(bad.length === 0, "no error in the page", bad.slice(0, 2));
  } finally { alive = false; await serving; await b.close(); }
  console.log(failed ? `${failed} FAILED` : "all ok");
  return failed;
}

// ---------------------------------------------------------------- story #512, phases 4 and 5: a browser's own capture; sheets, the problem page, rows
// The browser really captures its own tab (headless, a flag answers its question; never a window or the Mac's screen:
// preferCurrentTab, and the browser has only this tab). The window's true size, never emulated: the capture reads that.
async function captureWebRun(port, out) {
  fs.mkdirSync(out, {recursive: true});
  const url = `http://127.0.0.1:${port}/board/`;
  let failed = 0, b = null, stage = null, refuse = false, served = 0, alive = false, serving = null, key = "", shots = 0;
  const say = (ok, what, got) => { if (!ok) failed++; console.log(`${ok ? "ok    " : "FAILED"} ${what}${ok ? "" : ": " + JSON.stringify(got)}`); };
  const png = async name => { const r = await b.send("Page.captureScreenshot", {format: "png"}); if (name) fs.writeFileSync(path.join(out, name), Buffer.from(r.data, "base64")); return r.data; };
  const js = async e => JSON.parse(await b.evalJs(`JSON.stringify(${e})`));
  const q = id => `document.querySelector('[data-testid="${id}"]')`;
  const until = async (e, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(60)) if (await b.evalJs(`!!(${e})`)) return true; return false; };
  // a real press: the browser gives its capture only inside one
  const press = async id => {
    await b.evalJs(`${q(id)}.scrollIntoView({block: "nearest"})`);
    const p = await js(`(() => { const r = ${q(id)}.getBoundingClientRect(); return {x: r.left + r.width / 2, y: r.top + r.height / 2}; })()`);
    for (const type of ["mousePressed", "mouseReleased"]) await b.send("Input.dispatchMouseEvent", {type, x: p.x, y: p.y, button: "left", clickCount: 1});
  };
  // the browser's own picture, asked for from the sheet of the one the page drew
  const real = async () => { await press("board.capture"); await until(q("board.capture.real")); await sleep(150); await press("board.capture.real"); await sleep(250); return until(q("board.captureSheet")); };
  const text = id => js(`(${q(id)} || {}).innerText || ""`);
  const start = async (flags, before) => {
    if (b) { alive = false; await serving; await b.close(); }
    b = await launch(undefined, undefined, flags); served = 0; alive = true; stage = null;
    await b.send("Fetch.enable", {patterns: [{urlPattern: "*/v1/*"}]});
    serving = (async () => { while (alive) { for (; served < b.events.length; served++) {
      const e = b.events[served]; if (e.method !== "Fetch.requestPaused") continue;
      const {requestId, request} = e.params; key = request.headers["x-board-key"] || request.headers["X-Board-Key"] || key; if (request.url.endsWith("/v1/shot")) shots++;
      try { if (refuse) await b.send("Fetch.fulfillRequest", {requestId, responseCode: 401, responseHeaders: [{name: "Content-Type", value: "application/json"}], body: Buffer.from(JSON.stringify({error: {message: "wrong token"}})).toString("base64")}); else await b.send("Fetch.continueRequest", {requestId}); } catch {}
    } await sleep(30); } })();
    await load(before);
  };
  const load = async (before = "", settle = `document.querySelector(".tabs .tab")`) => {
    if (stage) await b.send("Page.removeScriptToEvaluateOnNewDocument", {identifier: stage});
    stage = (await b.send("Page.addScriptToEvaluateOnNewDocument", {source: `try { localStorage.clear(); } catch {}
      globalThis.streams = []; if (navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia) { const g = navigator.mediaDevices.getDisplayMedia.bind(navigator.mediaDevices); navigator.mediaDevices.getDisplayMedia = async o => { globalThis.wanted = o; const s = await g(o); streams.push(s); return s; }; }
      ${before}`})).identifier;
    await b.send("Page.navigate", {url}); await until(settle); await sleep(1500);
  };
  const LANES = (...on) => `localStorage.setItem("board.lanes", JSON.stringify({v: 1, order: ["chat", "agents", "todos", "mrs", "plan"], hidden: ${JSON.stringify(["chat", "agents", "todos", "mrs", "plan"].filter(x => !on.includes(x)))}, widths: {}, last: null}));`;
  const OPEN = (...ids) => `localStorage.setItem("board.openTodos", ${JSON.stringify(ids.join(","))});`;
  const note = t => b.evalJs(`(() => { const n = ${q("board.capture.note")}; n.value = ${JSON.stringify(t)}; n.dispatchEvent(new Event("input", {bubbles: true})); })()`);
  const row = async words => (JSON.parse(await b.evalJs(`fetch("../v1/board/thread", {headers: {"x-board-key": ${JSON.stringify(key)}}}).then(r => r.text())`)).rows ?? []).filter(r => (r.text || "").startsWith(words + "\n(shot from:"));
  const send = async (words, name) => { await note(words); await press("board.capture.send"); const ok = await until(`/^Sent to Claude/.test((${q("board.captureLine.text")} || {}).innerText || "")`, 12000); if (name) await png(name); if (!ok) return []; await until(`!${q("board.captureLine")}`, 9000); return row(words); };
  const ALLOW = ["--auto-accept-this-tab-capture", "--window-size=1366,1111", "--force-device-scale-factor=2"], DENY = ["--auto-reject-this-tab-capture", "--window-size=1280,987", "--force-device-scale-factor=2"];
  const chooseFile = async f => { const {root} = await b.send("DOM.getDocument", {}); const {nodeId} = await b.send("DOM.querySelector", {nodeId: root.nodeId, selector: "#capture-file"}); await b.send("DOM.setFileInputFiles", {nodeId, files: [f]}); };
  try {
    // ---- the browser takes it
    await start(ALLOW, LANES("agents", "todos") + OPEN(25));
    const size0 = await js(`[innerWidth, innerHeight, devicePixelRatio]`);
    await b.evalJs(`(() => { globalThis.heights = [innerHeight]; const go = () => { if (heights[heights.length - 1] !== innerHeight) heights.push(innerHeight); requestAnimationFrame(go); }; go(); })()`);
    say(await real(), "Use the browser's picture and its yes: the sheet");
    await sleep(700);
    const got = await js(`(() => { const i = document.querySelector(".capture-pic img"); return {w: i.naturalWidth, h: i.naturalHeight, live: streams.flatMap(s => s.getTracks()).filter(t => t.readyState === "live").length, asked: streams.length, now: innerHeight, low: Math.min(...heights), wanted, title: document.getElementById("capture-title").innerText}; })()`);
    say(got.asked === 1 && got.live === 0, "one capture, and it is stopped at once", got);
    say(got.w === size0[0] * size0[2] && Math.abs(got.h - got.low * size0[2]) <= 2, `the frame is as big as the page on this screen (${got.w} by ${got.h}; the page was ${size0[1]} px high, ${got.low} while it was shared)`, {got, size0});
    say(got.wanted.preferCurrentTab === true && got.wanted.audio === false && got.wanted.video.width.ideal === size0[0] * size0[2], "it asks for this tab, no sound, at the screen's size", got.wanted);
    const hint = await text("board.capture.hint");
    say(got.low === size0[1] ? hint === "" : /sharing bar made the page a little shorter/.test(hint), got.low === size0[1] ? "the page did not move" : `the browser's sharing bar moved the page by ${size0[1] - got.low} px, and the sheet says so`, hint);
    say(got.now === size0[1], "and the page is as it was after that", got);
    say(got.title === "Send this screen to Claude" && /^From: Work, Now \| To do, Needs you$/.test(await text("board.capture.from")), "it says this screen, and from where", got.title);
    say(/^About: to-do #25 /.test(await text("board.capture.about")), "one open row: About: to-do #25", await text("board.capture.about"));
    await png("web-taken.png");
    // against the browser's own screenshot of the same page at the height it had then
    const frame = await b.evalJs(`fetch(document.querySelector(".capture-pic img").src).then(() => "", () => "").then(() => { const i = document.querySelector(".capture-pic img"), c = document.createElement("canvas"); c.width = i.naturalWidth; c.height = i.naturalHeight; c.getContext("2d").drawImage(i, 0, 0); return c.toDataURL("image/png").split(",")[1]; })`);
    fs.writeFileSync(path.join(out, "web-frame.png"), Buffer.from(frame, "base64"));
    const W1 = "the row is cut off " + Date.now(), one = await send(W1, "web-sent.png");
    say(one.length === 1 && one[0].replyTo && one[0].replyTo.kind === "todo" && one[0].replyTo.id === 25, "one message, a reply to to-do #25", one);
    say(one.length === 1 && one[0].text.includes(`\n(shot from: Work, Now | To do, Needs you; open: to-do #25; ${size0[0]} by ${size0[1]})\n(screenshot: `), "its line: the lanes, the open row, the size", one[0] && one[0].text);
    const {windowId, bounds} = await b.send("Browser.getWindowForTarget", {});
    await b.send("Browser.setWindowBounds", {windowId, bounds: {height: bounds.height - (size0[1] - got.low)}}); await sleep(900);
    await b.evalJs("document.activeElement.blur(); document.documentElement.classList.add('capturing')"); await sleep(80); const seen = await png("web-real.png");
    const apart = await b.evalJs(`Promise.all([${JSON.stringify(frame)}, ${JSON.stringify(seen)}].map(d => new Promise((ok, bad) => { const i = new Image(); i.onload = () => { const c = document.createElement("canvas"); c.width = i.width; c.height = i.height; const g = c.getContext("2d"); g.drawImage(i, 0, 0); ok(g.getImageData(0, 0, c.width, c.height)); }; i.onerror = bad; const s = atob(d), u = new Uint8Array(s.length); for (let k = 0; k < s.length; k++) u[k] = s.charCodeAt(k); i.src = URL.createObjectURL(new Blob([u], {type: "image/png"})); }))).then(([x, y]) => { if (x.width !== y.width || Math.abs(x.height - y.height) > 2) return 100; let n = 0; for (let k = 0; k < Math.min(x.data.length, y.data.length); k += 4) if (Math.abs(x.data[k] - y.data[k]) > 24 || Math.abs(x.data[k + 1] - y.data[k + 1]) > 24 || Math.abs(x.data[k + 2] - y.data[k + 2]) > 24) n++; return 100 * n / (x.data.length / 4); })`);
    say(apart < 2, `the picture is the page: ${apart.toFixed(2)}% of its pixels apart from the browser's own screenshot`, apart);
    await b.send("Browser.setWindowBounds", {windowId, bounds: {height: bounds.height}});

    // ---- the row: taken off, two open, scrolled away, a story's page
    await load(LANES("agents", "todos") + OPEN(25)); await press("board.capture"); await until(q("board.captureSheet")); await press("board.capture.aboutOff"); await sleep(150);
    say(!await js(`!!${q("board.capture.about")}`), "× takes the row off"); const W2 = "not about it " + Date.now(), two = await send(W2);
    say(two.length === 1 && !two[0].replyTo && /open: to-do #25;/.test(two[0].text), "then it is a plain message; the line still names the open row", two);
    await load(LANES("todos") + OPEN(25, 24)); await press("board.capture"); await until(q("board.captureSheet"));
    say(!await js(`!!${q("board.capture.about")}`), "two rows open: about neither"); const W3 = "two rows " + Date.now(), three = await send(W3);
    say(three.length === 1 && !three[0].replyTo && /open: to-do #2[45], to-do #2[45];/.test(three[0].text), "and the line names both", three);
    await b.send("Browser.setWindowBounds", {windowId, bounds: {height: 640}});
    await load(LANES("todos") + OPEN(25)); await b.evalJs(`(() => { const r = document.getElementById("row-todo-25"); for (let p = r.parentElement; p; p = p.parentElement) p.scrollTop = p.scrollHeight; })()`); await sleep(300);
    say(await js(`document.getElementById("row-todo-25").getBoundingClientRect().bottom < 120`), "(the open row is scrolled away)", await js(`document.getElementById("row-todo-25").getBoundingClientRect().bottom`));
    await press("board.capture"); await until(q("board.captureSheet")); say(!await js(`!!${q("board.capture.about")}`), "a row that is not in the picture is not what it is about"); await press("board.capture.cancel"); await b.send("Browser.setWindowBounds", {windowId, bounds: {height: bounds.height}});
    await load(LANES("todos")); await b.evalJs(`document.querySelector(".tab-plan")?.click()`); await until(`document.querySelector('[data-testid^="ai.plan.row.acme/"]')`); await b.evalJs(`document.querySelector('[data-testid^="ai.plan.row.acme/"]')?.click()`); await until(`document.getElementById("plan-story")`, 3000);
    if (await js(`!!document.getElementById("plan-story")`)) {
      await press("board.capture"); await until(q("board.captureSheet")); const sw = "a story " + Date.now(), about = await text("board.capture.about"), st = await send(sw);
      say(/^About: story acme\//.test(about) && st.length === 1 && st[0].replyTo && st[0].replyTo.kind === "story" && / Plan, acme\//.test(st[0].text) && !/open:/.test(st[0].text), "a story's page: about that story", {about, st});
    } else say(false, "a story's page opens");

    // ---- another window picked; a browser that cannot say what it captured
    await load(LANES("agents") + `navigator.mediaDevices.getDisplayMedia = async () => { const c = document.createElement("canvas"); c.width = 800; c.height = 500; const g = c.getContext("2d"); let n = 0; const t = () => { g.fillStyle = "#345"; g.fillRect(0, 0, 800, 500); g.fillStyle = "#fff"; g.font = "40px sans-serif"; g.fillText("Another window " + n++, 40, 90); }; t(); setInterval(t, 50); const s = c.captureStream(20); streams.push(s); return s; };`);
    await real(); await sleep(300);
    say(await text("board.capture.from") === "From: a window you picked in the browser" && /may not be the board/.test(await text("board.capture.hint")) && await js(`document.getElementById("capture-title").innerText`) === "Send a picture to Claude", "another window: shown, and never called this screen", await text("board.captureSheet"));
    await png("web-other.png"); const W4 = "other " + Date.now(), four = await send(W4);
    say(four.length === 1 && /\(shot from: a window picked in the browser; the board showed Work, Now; /.test(four[0].text), "its line says so", four);
    say(await js(`streams.every(s => s.getTracks().every(t => t.readyState === "ended"))`), "and that capture is stopped too");

    // ---- he says no; then chooses a picture
    const pic = path.join(out, "web-chosen-source.png"); fs.writeFileSync(pic, Buffer.from(frame, "base64")); const txt = path.join(out, "not-a-picture.txt"); fs.writeFileSync(txt, "words");
    const still = () => until(`/^The browser took no picture. This is the one the board drew/.test((${q("board.capture.hint")} || {}).innerText || "") && document.querySelector(".capture-pic img") && !${q("board.capture.send")}.disabled && ${q("board.capture.real")}`);
    await start(DENY, LANES("agents", "todos") + OPEN(25)); await press("board.capture"); await until(q("board.captureSheet")); await note("kept");
    say(await js(`${q("board.capture.real")}.getBoundingClientRect().height`) >= 36, "Use the browser's picture: high enough to press", await js(`${q("board.capture.real")}.getBoundingClientRect().height`)); await press("board.capture.real");
    say(await still() && await js(`${q("board.capture.note")}.value === "kept"`), "he says no: the board's own picture is back, with a line and his note", await text("board.captureSheet")); await png("web-no-back.png");
    await start(DENY, LANES("agents", "todos") + OPEN(25) + `navigator.mediaDevices.getDisplayMedia = () => new Promise(ok => { globalThis.lateYes = ok; }); { const t = setTimeout; globalThis.setTimeout = (f, ms, ...a) => t(f, ms === 120000 ? 300 : ms, ...a); }`);
    await press("board.capture"); await until(q("board.captureSheet")); await press("board.capture.real"); say(await still(), "a question nobody answers: the same, after its time");
    say(await b.evalJs(`(() => { let stopped = 0; lateYes({getTracks: () => [{stop() { stopped++; }}]}); return new Promise(r => setTimeout(() => r(stopped), 50)); })()`) === 1, "a yes after that is stopped at once");
    await start(DENY, LANES("agents", "todos") + OPEN(25) + `HTMLCanvasElement.prototype.toBlob = function (ok) { ok(null); };`); const n0 = shots;
    await press("board.capture"); await until(q("board.captureSheet")); await press("board.capture.askAgain"); await sleep(600);
    say(/^No picture was taken: the browser was not allowed to/.test(await text("board.capture.none")) && await js(`${q("board.capture.send")}.disabled && !document.querySelector(".capture-pic") && !${q("board.capture.from")}`), "he says no: why, no picture, nothing to send", await text("board.captureSheet"));
    await png("web-no.png"); await note("typed before"); await press("board.capture.askAgain"); await sleep(600);
    say(await js(`(${q("board.capture.note")} || {}).value === "typed before"`), "Ask again keeps his note");
    await chooseFile(txt); await sleep(300); say(/not a picture/.test(await text("board.capture.hint")) && await js(`${q("board.capture.send")}.disabled`), "a file that is no picture is refused in words", await text("board.capture.hint"));
    await chooseFile(pic); say(await until(`document.querySelector(".capture-pic img") && !${q("board.capture.send")}.disabled`), "a chosen picture is shown"); await sleep(300);
    say(await text("board.capture.from") === "From: a picture you chose" && /^About: to-do #25/.test(await text("board.capture.about")), "it says it was chosen; the row stays", await text("board.captureSheet"));
    await png("web-chosen.png"); say(shots === n0, "nothing went up before Send"); const W5 = "chosen " + Date.now(), five = await send(W5);
    say(five.length === 1 && /\(shot from: a chosen picture; the board showed Work, Now \| To do, Needs you; open: to-do #25; /.test(five[0].text) && five[0].replyTo && five[0].replyTo.id === 25, "its line says so, and it is a reply to the row", five);
    // Escape goes back to the button it came from
    await press("board.capture"); await until(q("board.captureSheet")); await b.send("Input.dispatchKeyEvent", {type: "keyDown", key: "Escape", code: "Escape"}); await sleep(200);
    say(await js(`!${q("board.captureSheet")} && document.activeElement.id === "capture-btn"`), "Escape closes it, the focus back on the camera");

    // ---- neither can be had (a phone or a plain http address, and the page cannot be drawn)
    for (const [w, h, touch] of [[390, 844, true], [820, 1180, true], [1280, 900, false]]) {
      await b.send("Emulation.setDeviceMetricsOverride", {width: w, height: h, deviceScaleFactor: 2, mobile: touch}); await b.send("Emulation.setTouchEmulationEnabled", {enabled: touch, maxTouchPoints: touch ? 5 : 1});
      await b.send("Emulation.setEmulatedMedia", {features: touch ? [{name: "pointer", value: "coarse"}, {name: "hover", value: "none"}] : [{name: "pointer", value: "fine"}, {name: "hover", value: "hover"}]});
      await load(LANES("todos") + OPEN(25) + `Object.defineProperty(navigator, "mediaDevices", {value: undefined}); HTMLCanvasElement.prototype.toBlob = function (ok) { ok(null); };`);
      await b.evalJs(`document.querySelector(".tab-todos:not(.on)")?.click()`); await sleep(400);
      await b.evalJs(`${q("board.capture")}.click()`); await until(q("board.captureSheet")); await sleep(200);
      const m = await js(`(() => { const r = ${q("board.capture.choose")}.getBoundingClientRect(), s = ${q("board.capture.send")}.getBoundingClientRect(); return {h: r.height, in: s.bottom <= innerHeight && r.right <= innerWidth, again: !!${q("board.capture.askAgain")}, words: ${q("board.capture.none")}.innerText}; })()`);
      say(/could not draw this screen/.test(m.words) && !m.again && m.in && m.h >= (touch ? 44 : 36), `${w}: no picture of any kind: Choose a picture at once`, m); await png(`web-choose-${w}.png`);
    }

    // ---- the button on every sheet, with the stand-in for the app (a phone and an iPad) and without
    const click = id => b.evalJs(`${q(id)}.click()`);
    const answer = async () => { await until("globalThis.asked > 0", 3000); await b.evalJs("globalThis.asked = 0"); const r = await b.send("Page.captureScreenshot", {format: "jpeg", quality: 70}); await b.evalJs(`window.dispatchEvent(new CustomEvent("nr-native", {detail: {kind: "capture", picture: {mime: "image/jpeg", base64: ${JSON.stringify(r.data)}}}}))`); };
    const STAND = `globalThis.asked = 0; globalThis.nrNativeStandIn = {features: {capture: true}, postMessage(m) { if (m.op === "capture") globalThis.asked++; }};`;
    const places = [
      ["settings", /^Settings, Tokens$/, async () => { await click("board.settingsBtn"); await until(q("board.settingsTab.tokens")); await click("board.settingsTab.tokens"); }, "board.settingsClose"],
      ["search", /^Search$/, () => click("board.search"), "board.searchClose"],
      ["changes", /^Changes of (PR|MR) !41$/, async () => { await b.evalJs(`document.querySelector(".tab-changes:not(.on)")?.click()`); await until(q("ai.changes.diff.shop-api!41")); await click("ai.changes.diff.shop-api!41"); await until(q("board.diff.files")); }, "board.diff.close"],
      ["watcher", /^Watcher run: /, async () => { await b.evalJs(`document.querySelector(".tab-agents:not(.on)")?.click()`); await until(`document.querySelector('[data-testid="ai.agents.watchers.toggle"]')`); await b.evalJs(`document.querySelector('[data-testid="ai.agents.watchers.toggle"][aria-expanded="false"]')?.click()`); await until(`document.querySelector('[data-testid^="ai.agents.watcher.open"]')`); await b.evalJs(`document.querySelector('[data-testid^="ai.agents.watcher.open"]').click()`); }, "board.watcherCard.close"],
      ["graph", /^Graph of To do$/, async () => { await click("board.lane.todos.graph"); await until(q("ai.todos.graph.wide")); await click("ai.todos.graph.wide"); }, "board.graphSheet.close"],
      ["keys", /^Keys$/, () => click("board.keys"), "board.keysClose"],
    ];
    for (const size of ["default", "huge"]) for (const [w, h, touch] of [[390, 844, true], [820, 1180, true], [1366, 1024, true], [1280, 900, false]]) {
      await b.send("Emulation.setDeviceMetricsOverride", {width: w, height: h, deviceScaleFactor: 2, mobile: touch}); await b.send("Emulation.setTouchEmulationEnabled", {enabled: touch, maxTouchPoints: touch ? 5 : 1});
      await b.send("Emulation.setEmulatedMedia", {features: touch ? [{name: "pointer", value: "coarse"}, {name: "hover", value: "none"}] : [{name: "pointer", value: "fine"}, {name: "hover", value: "hover"}]});
      for (const [place, from, go, close] of places) {
        const tag = `${w} ${size} ${place}`;
        if (place === "graph" && w <= 820) continue; // Wide is offered only where the sheet is wider than the lane
        await load(STAND + `localStorage.setItem("board.textSize", "${size}");` + LANES("agents", "todos", "mrs")); await go(); await until(q(`board.capture.${place}`), 4000); await sleep(400);
        const m = await js(`(() => { const x = ${q(`board.capture.${place}`)}, c = ${q(close)}; if (!x || !c) return null; const r = x.getBoundingClientRect(), k = c.getBoundingClientRect(), at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return {w: r.width, h: r.height, gap: k.left - r.right, dy: Math.abs(r.top - k.top), dh: Math.abs(r.height - k.height), in: r.left >= 0 && k.right <= innerWidth && r.top >= 0 && k.bottom <= innerHeight, hit: !!at && x.contains(at), wrap: k.height > 70}; })()`);
        say(m && m.in && m.hit && m.gap >= 6 && m.gap <= 10 && m.dy < 1 && m.dh < 1 && !m.wrap && m.w >= 44 && m.h >= (touch ? 44 : 36), `${tag}: the camera beside Close, as tall as it, on screen`, m);
        await png(`sheet-${place}-${w}-${size}.png`);
        if (size === "huge" && w !== 390) continue;
        await click(`board.capture.${place}`); await answer(); const up = await until(q("board.captureSheet"), 3000), f = (await text("board.capture.from")).replace(/^From: /, "");
        say(up && from.test(f), `${tag}: from "${f}"`, f);
        if (w === 1280) {
          const about = await text("board.capture.about"), words = `${place} ` + Date.now(), r = await send(words);
          say(r.length === 1 && r[0].text.includes(`(shot from: ${f}; `) && (place === "changes" ? /^About: (PR|MR) !41 /.test(about) && r[0].replyTo && r[0].replyTo.kind === "change" : !about && !r[0].replyTo), `${tag}: sent, its line right${place === "changes" ? ", a reply to that row" : ""}`, {about, r});
          say(await js(`!!${q(close)}`), `${tag}: the sheet is still open after it`);
        } else { await click("board.capture.cancel"); await sleep(150); say(await js(`document.activeElement.id === "capture-btn-${place}"`), `${tag}: Cancel goes back to it`); }
      }
    }
    // a pairing code or a typed token in Settings is never taken
    await load(STAND); refuse = true; await load(STAND + `sessionStorage.clear();`, q("board.token")); await sleep(500);
    say(await js(`!!${q("board.capture.problem")}`), "the problem page has the button");
    await b.evalJs(`(() => { const t = document.getElementById("token"); t.value = "abc"; t.dispatchEvent(new Event("input", {bubbles: true})); })()`); await sleep(100); await click("board.capture.problem"); await sleep(300);
    say(/^Not while a token is showing/.test(await text("board.captureLine.text")) && !await js(`!!${q("board.captureSheet")}`), "not while a token is typed", await text("board.captureLine.text"));
    await b.evalJs(`(() => { const t = document.getElementById("token"); t.value = ""; t.dispatchEvent(new Event("input", {bubbles: true})); })()`); await sleep(100);
    await click("board.capture.problem"); await answer(); await until(q("board.captureSheet")); say(await text("board.capture.from") === "From: Problem page: This bridge wants its token", "it says which problem", await text("board.capture.from")); await png("sheet-problem-1280.png");
    const W6 = "a problem " + Date.now(), n1 = shots; await note(W6); await click("board.capture.send"); await sleep(1500);
    say(await text("board.captureLine.text") === "Screenshot kept. It is sent when the board works again." && shots === n1, "it is kept, and says when it goes; nothing is tried", await text("board.captureLine.text")); await png("problem-kept.png");
    refuse = false; await b.evalJs(`(() => { const t = document.getElementById("token"); t.value = "abc"; t.dispatchEvent(new Event("input", {bubbles: true})); [...document.querySelectorAll('[data-testid="board.token"] button.send')][0].click(); })()`);
    say(await until(`/^Sent to Claude/.test((${q("board.captureLine.text")} || {}).innerText || "")`, 12000), "the board works again: it goes by itself", await text("board.captureLine.text")); const six = await row(W6);
    say(six.length === 1 && /\(shot from: Problem page: This bridge wants its token; /.test(six[0].text), "once, with its line", six);
    for (const [w, h] of [[390, 844], [820, 1180]]) { refuse = true; await b.send("Emulation.setDeviceMetricsOverride", {width: w, height: h, deviceScaleFactor: 2, mobile: true}); await load(STAND, q("board.token")); await sleep(400); await png(`sheet-problem-${w}.png`); refuse = false; }
    const bad = b.events.filter(e => e.method === "Runtime.exceptionThrown"); say(bad.length === 0, "no error in the page", bad.slice(0, 2));
  } finally { alive = false; if (serving) await serving; if (b) await b.close(); }
  console.log(failed ? `${failed} FAILED` : "all ok");
  return failed;
}

// ---------------------------------------------------------------- story #512: the page draws itself (Utils/Draw.js), nobody asked
// Each picture against the browser's own screenshot of the same page (the share of pixels more than 24 apart on a colour).
async function captureDrawRun(port, out, rest = false) {
  fs.mkdirSync(out, {recursive: true});
  const b = await launch(), url = `http://127.0.0.1:${port}/board/`;
  let failed = 0, stage = null, shots = 0, served = 0, alive = true, key = "", phone = null;
  const say = (ok, what, got) => { if (!ok) failed++; console.log(`${ok ? "ok    " : "FAILED"} ${what}${ok ? "" : ": " + JSON.stringify(got)}`); };
  const js = async e => JSON.parse(await b.evalJs(`JSON.stringify(${e})`)), q = id => `document.querySelector('[data-testid="${id}"]')`;
  const until = async (e, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(60)) if (await b.evalJs(`!!(${e})`)) return true; return false; };
  const grab = async name => { const r = await b.send("Page.captureScreenshot", {format: "png"}); if (name) fs.writeFileSync(path.join(out, name), Buffer.from(r.data, "base64")); return r.data; };
  const click = id => b.evalJs(`${q(id)}.click()`), text = id => js(`(${q(id)} || {}).innerText || ""`), tab = t => b.evalJs(`document.querySelector(".tab-${t}:not(.on)")?.click()`);
  await b.send("Fetch.enable", {patterns: [{urlPattern: "*/v1/*"}, {urlPattern: "*/v1/status*", requestStage: "Response"}]});
  const serving = (async () => { while (alive) { for (; served < b.events.length; served++) {
    const e = b.events[served]; if (e.method !== "Fetch.requestPaused") continue;
    const {requestId, request, responseStatusCode} = e.params; key = request.headers["x-board-key"] || request.headers["X-Board-Key"] || key; if (!responseStatusCode && request.url.endsWith("/v1/shot")) shots++;
    const json = o => b.send("Fetch.fulfillRequest", {requestId, responseCode: 200, responseHeaders: [{name: "Content-Type", value: "application/json"}], body: Buffer.from(JSON.stringify(o)).toString("base64")});
    try {
      if (phone && request.url.endsWith("/v1/phone/pair")) await json({text: phone, expiresAt: Date.now() + 3e5});
      else if (phone && responseStatusCode === 200) { const r = await b.send("Fetch.getResponseBody", {requestId}); await json({...JSON.parse(r.base64Encoded ? Buffer.from(r.body, "base64").toString() : r.body), phone: {on: true, paired: false, devices: [], state: "idle", online: true}}); }
      else await b.send("Fetch.continueRequest", {requestId});
    } catch {}
  } await sleep(30); } })();
  const view = async (w, h, touch) => {
    await b.send("Emulation.setDeviceMetricsOverride", {width: w, height: h, deviceScaleFactor: 2, mobile: touch}); await b.send("Emulation.setTouchEmulationEnabled", {enabled: touch, maxTouchPoints: touch ? 5 : 1});
    await b.send("Emulation.setEmulatedMedia", {features: touch ? [{name: "pointer", value: "coarse"}, {name: "hover", value: "none"}] : [{name: "pointer", value: "fine"}, {name: "hover", value: "hover"}]});
  };
  const load = async (on, size = "default", before = "") => {
    if (stage) await b.send("Page.removeScriptToEvaluateOnNewDocument", {identifier: stage});
    const all = ["chat", "agents", "todos", "mrs", "plan"];
    stage = (await b.send("Page.addScriptToEvaluateOnNewDocument", {source: `try { localStorage.clear(); localStorage.setItem("board.lanes", JSON.stringify({v: 1, order: ${JSON.stringify(all)}, hidden: ${JSON.stringify(all.filter(x => !on.includes(x)))}, widths: {}, last: null})); localStorage.setItem("board.openTodos", "25"); localStorage.setItem("board.textSize", "${size}"); } catch {}
      globalThis.askedFor = 0; if (navigator.mediaDevices) navigator.mediaDevices.getDisplayMedia = async () => { askedFor++; throw new DOMException("no", "NotAllowedError"); }; ${before}`})).identifier;
    await b.send("Page.navigate", {url}); await until(`document.querySelector(".tabs .tab")`); await sleep(1500);
  };
  const scroll = y => b.evalJs(`[...document.querySelectorAll("*")].filter(e => e.scrollHeight > e.clientHeight + 40 && /auto|scroll/.test(getComputedStyle(e).overflowY)).forEach(e => e.scrollTop = ${y})`);
  // presses the camera on screen, waits for the sheet, and answers how far its picture is from what was there
  const LOAD = `const load = src => new Promise((ok, bad) => { const i = new Image(); i.onload = () => { const c = document.createElement("canvas"); c.width = i.naturalWidth; c.height = i.naturalHeight; const g = c.getContext("2d"); g.drawImage(i, 0, 0); ok([c, g.getImageData(0, 0, c.width, c.height)]); }; i.onerror = bad; i.src = src; });`;
  const take = async (id = "board.capture", name = "") => {
    await b.evalJs("document.activeElement && document.activeElement.blur()"); // the camera is never in its own picture
    await b.evalJs(`document.documentElement.classList.add("capturing")`); await sleep(60); const seen = await grab(name && name + "-seen.png"); await b.evalJs(`document.documentElement.classList.remove("capturing")`);
    await click(id); if (!await until(q("board.captureSheet"))) return null;
    const r = JSON.parse(await b.evalJs(`(async () => { ${LOAD} const i = document.querySelector(".capture-pic img"); if (!i) return JSON.stringify({none: true}); const [c, A] = await load(i.src), d = atob(${JSON.stringify(seen)}), u = new Uint8Array(d.length); for (let k = 0; k < d.length; k++) u[k] = d.charCodeAt(k); const [, B] = await load(URL.createObjectURL(new Blob([u], {type: "image/png"})));
      if (A.width !== B.width || A.height !== B.height) return JSON.stringify({sizes: [A.width, A.height, B.width, B.height]}); const S = 64, blocks = new Map(); let n = 0; for (let k = 0; k < A.data.length; k += 4) if ([0, 1, 2].some(z => Math.abs(A.data[k + z] - B.data[k + z]) > 24)) { n++; const p = k / 4, x = p % A.width, at = (x / S | 0) + "," + ((p - x) / A.width / S | 0); blocks.set(at, (blocks.get(at) || 0) + 1); }
      // the worst small block (32 px): a word on another line is little of a whole picture, which 2% lets
      // off, and all of its block. A block that is right one CSS pixel higher or lower is rounding, not another place.
      const apartAt = (at, dy) => { const [bx, by] = at.split(",").map(v => v * S); let m = 0; for (let y = by; y < Math.min(by + S, A.height); y++) for (let x = bx; x < Math.min(bx + S, A.width); x++) { const k = (y * A.width + x) * 4, j = (Math.max(0, Math.min(A.height - 1, y + dy)) * A.width + x) * 4; if ([0, 1, 2].some(z => Math.abs(A.data[k + z] - B.data[j + z]) > 24)) m++; } return m; };
      const [where, most] = [...blocks].filter(b => b[1] > S * S / 10).map(([at, m]) => [at, Math.min(m, ...[-2, -1, 1, 2].map(dy => apartAt(at, dy)))]).sort((p, r) => r[1] - p[1])[0] || ["", 0];
      return JSON.stringify({apart: +(400 * n / A.data.length).toFixed(2), worst: +(100 * most / S / S).toFixed(1), where, asked: askedFor, png: c.toDataURL("image/png").split(",")[1]}); })()`));
    if (name && r.png) fs.writeFileSync(path.join(out, name + "-drawn.png"), Buffer.from(r.png, "base64")); return r;
  };
  const boxOf = sel => js(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return {x: r.left, y: r.top, w: r.width, h: r.height}; })()`);
  // is this element's box one flat colour in the picture (nothing of what it holds can be read)?
  const covered = async r => (await b.evalJs(`(async () => { ${LOAD} const [, A] = await load(document.querySelector(".capture-pic img").src), k = devicePixelRatio, lo = [255, 255, 255], hi = [0, 0, 0]; let n = 0; for (let y = Math.ceil((${r.y} + 4) * k); y < (${r.y + r.h} - 4) * k; y++) for (let x = Math.ceil((${r.x} + 12) * k); x < (${r.x + r.w} - 12) * k; x++) { n++; for (const z of [0, 1, 2]) { const v = A.data[(y * A.width + x) * 4 + z]; lo[z] = Math.min(lo[z], v); hi[z] = Math.max(hi[z], v); } } return n > 500 && [0, 1, 2].every(z => hi[z] - lo[z] <= 3); })()`)) === true;
  try {
    const places = [
      ["lanes", ["chat", "agents", "todos", "mrs"], async () => {}, "board.capture"], ["chat", ["chat"], () => tab("chat"), "board.capture"],
      ["work-scrolled", ["agents"], async () => { await tab("agents"); await sleep(300); await scroll(333); }, "board.capture"],
      ["todos-scrolled", ["todos"], async () => { await tab("todos"); await sleep(300); await scroll(271); }, "board.capture"],
      ["prs", ["mrs"], () => tab("changes"), "board.capture"], ["plan", ["plan"], () => tab("plan"), "board.capture"],
      ["graph", ["todos"], async () => { await tab("todos"); await sleep(300); await click("board.lane.todos.graph"); }, "board.capture"],
      ["settings", ["agents"], async () => { await click("board.settingsBtn"); await sleep(300); await click("board.settingsTab.tokens"); await sleep(500); await scroll(90); }, "board.capture.settings"],
      ["search", ["agents"], () => click("board.search"), "board.capture.search"], ["keys", ["agents"], () => click("board.keys"), "board.capture.keys"],
      ["changes", ["mrs"], async () => { await tab("changes"); await until(q("ai.changes.diff.shop-api!41")); await click("ai.changes.diff.shop-api!41"); await until(q("board.diff.files")); }, "board.capture.changes"],
    ];
    for (const [w, h, touch, size] of [[390, 844, true, "default"], [320, 568, true, "huge"], [820, 1180, true, "huge"], [1280, 900, false, "default"]]) for (const [name, on, go, id] of rest ? [] : places) {
      await view(w, h, touch); await load(on, size); await go(); await sleep(700);
      const tag = `${name}-${w}-${size}`, r = await take(id, tag);
      say(r && r.apart < 2 && r.worst < 25 && r.asked === 0, `${tag}: one tap, nobody asked, the picture is the screen (${r && r.apart}% of its pixels apart, ${r && r.worst}% in the worst block ${r && r.where})`, r && {...r, png: undefined});
      say(await text("board.capture.hint") === "", `${tag}: nothing left out`, await text("board.capture.hint"));
    }
    say(shots === 0, "no picture has left the page before a Send", shots);
    await view(390, 844, true); await load(["agents"]); await tab("agents"); await sleep(400); { const at = await boxOf("#capture-btn"), before = await take(); say(before && await covered({x: at.x - 6, y: at.y, w: at.w + 12, h: at.h - 4}) && !await js(`document.documentElement.classList.contains("capturing")`), "the camera is not in its own picture, and is back on the screen", {at}); }

    // ---- a phone's browser (no capture of its own), from Chat: taken and sent
    await view(390, 844, true); await load(["chat", "agents"], "default", `Object.defineProperty(navigator, "mediaDevices", {value: undefined});`); await tab("chat"); await sleep(300);
    await take(); say(!await js(`!!${q("board.capture.real")}`), "a phone's browser: no picture of the browser's own is offered"); const words = "from a phone's browser " + Date.now();
    await b.evalJs(`(() => { const n = ${q("board.capture.note")}; n.value = ${JSON.stringify(words)}; n.dispatchEvent(new Event("input", {bubbles: true})); })()`); await click("board.capture.send");
    say(await until(`/^Sent to Claude/.test((${q("board.captureLine.text")} || {}).innerText || "")`, 12000), "sent", await text("board.captureLine.text"));
    const rows = JSON.parse(await b.evalJs(`fetch("../v1/board/thread", {headers: {"x-board-key": ${JSON.stringify(key)}}}).then(r => r.text())`)).rows.filter(r => (r.text || "").startsWith(words));
    say(rows.length === 1 && /\n\(shot from: Chat; 390 by 844\)\n\(screenshot: \//.test(rows[0].text), "one message: the note, where it is from, the picture", rows); await sleep(500); await grab("sent-chat-390.png");

    // ---- a code or a token on the screen is covered
    await view(1280, 900, false); phone = "rhpair1:made-up-for-this-test"; await load(["agents"]); await click("board.settingsBtn"); await sleep(400); await click("board.settingsTab.connection").catch(() => {}); await until(q("board.phonePair"), 4000);
    await click("board.phonePair"); await until(q("board.phoneQr"), 4000); await b.evalJs(`${q("board.phoneQr")}.scrollIntoView({block: "center"})`); await sleep(300);
    const qr = await boxOf(".phone-qr"), words2 = await boxOf(".settings-pairtext-code"); let r = await take("board.capture.settings", "secret-qr");
    say(r && !r.none && await covered(qr) && await covered(words2), "a pairing QR code and its text: one flat box each in the picture", {r: r && {...r, png: undefined}, qr, words2});
    say(/code or token on this screen is covered/.test(await text("board.capture.hint")) && !await js(`!!${q("board.capture.real")}`), "the sheet says so, and the browser's own picture is not offered", await text("board.captureSheet")); await grab("secret-sheet.png");
    phone = null; await load(["agents"], "default", `sessionStorage.clear();`); await click("board.settingsBtn"); await sleep(300); await click("board.settingsTab.connection").catch(() => {}); await until(q("board.profileAdd"), 3000); await click("board.profileAdd"); await until(`document.getElementById("profilePairing")`, 3000);
    await b.evalJs(`(() => { const t = document.getElementById("profilePairing"); t.value = "rhpair1:made-up-typed"; t.dispatchEvent(new Event("input", {bubbles: true})); })()`); await sleep(200);
    const typed = await boxOf("#profilePairing"); r = await take("board.capture.settings", "secret-typed");
    say(r && !r.none && await covered(typed), "a typed pairing text: covered", {r: r && {...r, png: undefined}, typed});

    // ---- a picture that is not loaded is an empty box, and the sheet says so; no drawing at all: he chooses one
    await load(["agents"]); await b.evalJs(`(() => { const i = document.createElement("img"); i.width = 80; i.height = 40; document.querySelector(".tabs").prepend(i); i.src = "nothing-here.png"; })()`); await sleep(400); await take();
    say(/^One picture on this screen could not be drawn/.test(await text("board.capture.hint")), "a picture that is not there: the sheet says so", await text("board.capture.hint"));
    const bad = b.events.filter(e => e.method === "Runtime.exceptionThrown"); say(bad.length === 0, "no error in the page", bad.slice(0, 2));
  } finally { alive = false; await serving; await b.close(); }
  console.log(failed ? `${failed} FAILED` : "all ok");
  return failed;
}

// To-do #3253: four made-up pictures of different shapes (wide, tall, square, small), each with its number on it.
const SWIPE_PICTURE = `(n, w, h, hue) => { const c = document.createElement("canvas"); c.width = w; c.height = h; const g = c.getContext("2d");
  const s = g.createLinearGradient(0, 0, 0, h); s.addColorStop(0, "hsl(" + hue + ",45%,62%)"); s.addColorStop(1, "hsl(" + (hue + 40) + ",50%,30%)"); g.fillStyle = s; g.fillRect(0, 0, w, h);
  g.fillStyle = "hsl(" + (hue + 160) + ",60%,82%)"; g.beginPath(); g.arc(w * 0.72, h * 0.28, Math.min(w, h) * 0.12, 0, 7); g.fill();
  for (let k = 0; k < 3; k++) { g.fillStyle = "hsl(" + (hue + 60) + ",35%," + (34 - k * 9) + "%)"; g.beginPath(); g.moveTo(0, h); for (let i = 0; i <= 8; i++) g.lineTo(w * i / 8, h * (0.55 + k * 0.13) + (i % 2 ? -1 : 1) * h * (0.09 - k * 0.02)); g.lineTo(w, h); g.fill(); }
  g.fillStyle = "#fff"; g.font = "bold " + Math.round(Math.min(w, h) * 0.3) + "px sans-serif"; g.textAlign = "center"; g.textBaseline = "middle"; g.fillText(String(n), w / 2, h / 2);
  return c.toDataURL("image/png").split(",")[1]; }`;
async function swipeRun(port, out) {
  fs.mkdirSync(out, {recursive: true});
  const b = await launch(); const url = `http://127.0.0.1:${port}/board/#/chat`;
  let failed = 0;
  const say = (ok, what, got) => { if (!ok) failed++; console.log(`${ok ? "ok    " : "FAILED"} ${what}${ok ? "" : ": " + JSON.stringify(got)}`); };
  const png = async name => { const r = await b.send("Page.captureScreenshot", {format: "png"}); fs.writeFileSync(path.join(out, name), Buffer.from(r.data, "base64")); };
  const js = async e => { const r = await b.evalJs(`JSON.stringify(${e})`); return r === undefined ? null : JSON.parse(r); };
  const q = id => `document.querySelector('[data-testid="${id}"]')`;
  const until = async (e, ms = 5000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (await b.evalJs(`!!(${e})`)) return true; return false; };
  // the notes: seven of words, one with four pictures, one with one
  await b.send("Page.navigate", {url: "about:blank"});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nr-swipe-"));
  const files = [];
  for (const [i, [w, h, hue]] of [[1600, 900, 200], [900, 1700, 20], [1200, 1200, 270], [320, 240, 130]].entries()) { const f = path.join(dir, `p${i + 1}.png`); fs.writeFileSync(f, Buffer.from(await b.evalJs(`(${SWIPE_PICTURE})(${i + 1}, ${w}, ${h}, ${hue})`), "base64")); files.push(f); }
  const RUN = new URL("../../tests/helpers/run-bridge.mjs", import.meta.url).pathname;
  const note = (words, ...pics) => { const r = spawnSync(process.execPath, [RUN, "--say", words, "--app", "chat", ...pics.flatMap(p => ["--image", p]), "--port", String(port)], {encoding: "utf8", cwd: os.tmpdir()}); if (r.status !== 0) throw new Error(r.stderr + r.stdout); };
  for (let i = 1; i <= 7; i++) note(`Line ${i} of the morning: nothing waits on you.`);
  note("One picture alone.", files[2]);
  note("Here are the four screens you asked for.", ...files);
  // where the viewer is: the count, which picture is in the middle of the screen, its zoom, the strip's place
  const SEE = `(() => { const v = ${q("board.picViewer")}; if (!v) return null; const s = ${q("board.picViewer.stage")}.getBoundingClientRect(), mid = s.left + s.width / 2;
    const imgs = [...v.querySelectorAll(".pic-viewer-slide")].map((e, i) => { const r = e.getBoundingClientRect(); return {i: i + 1, off: Math.round(r.left - s.left), img: !!e.querySelector("img"), cur: e.classList.contains("cur")}; });
    const cur = v.querySelector(".pic-viewer-slide.cur img"), t = cur && cur.style.transform || "", k = /scale\\(([\\d.]+)\\)/.exec(t), at = imgs.find(x => Math.abs(x.off) < 2);
    return {count: (${q("board.picViewer.count")} || {}).textContent || "", said: (${q("board.picViewer.said")} || {}).textContent || "", at: at ? at.i : 0, cur: (imgs.find(x => x.cur) || {}).i, off: (imgs.find(x => x.cur) || {}).off, drawn: imgs.filter(x => x.img).map(x => x.i), zoom: k ? +k[1] : 1, t, top: cur ? Math.round(cur.getBoundingClientRect().top) : 0, prev: !!${q("board.picViewer.prev")}, next: !!${q("board.picViewer.next")}, focus: document.activeElement ? document.activeElement.id : ""}; })()`;
  const see = () => js(SEE);
  const BEHIND = `(() => { const l = ${q("ai.chat.log")}; return {page: [scrollX, scrollY], log: Math.round(l.scrollTop), panes: [...document.querySelectorAll(".pane, .chatlog-notes .bubble")].map(e => { const r = e.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top)]; })}; })()`;
  const touch = (type, pts) => b.send("Input.dispatchTouchEvent", {type, touchPoints: pts});
  // one finger from (x, y) by (dx, dy) in `ms`, lifted at once or held still first; stop: leave it down
  const swipe = async (x, y, dx, dy, {ms = 240, hold = 150, stop = false} = {}) => {
    await touch("touchStart", [{x, y}]);
    const n = Math.max(3, Math.round(ms / 16));
    for (let i = 1; i <= n; i++) { await touch("touchMove", [{x: x + dx * i / n, y: y + dy * i / n}]); await sleep(ms / n); }
    if (stop) return;
    if (hold) await sleep(hold);
    await touch("touchEnd", []);
  };
  const tap = async (x, y) => { await touch("touchStart", [{x, y}]); await sleep(30); await touch("touchEnd", []); };
  const twice = async (x, y) => { await tap(x, y); await sleep(70); await tap(x, y); await sleep(350); };
  const press = async (key, code) => { for (const type of ["keyDown", "keyUp"]) await b.send("Input.dispatchKeyEvent", {type, key, code: key, windowsVirtualKeyCode: code}); };
  const click = async (x, y) => { await b.send("Input.dispatchMouseEvent", {type: "mouseMoved", x, y}); for (const type of ["mousePressed", "mouseReleased"]) await b.send("Input.dispatchMouseEvent", {type, x, y, button: "left", clickCount: 1}); };
  const mid = e => js(`(() => { const r = ${e}.getBoundingClientRect(); return {x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), w: Math.round(r.width), h: Math.round(r.height)}; })()`);
  const FOUR = `[...document.querySelectorAll('[data-testid^="ai.chat.images."]')].filter(e => e.children.length === 4).pop()`, ONE = `[...document.querySelectorAll('[data-testid^="ai.chat.images."]')].filter(e => e.children.length === 1).pop()`;
  const load = async (w, h, finger) => {
    await b.send("Emulation.setDeviceMetricsOverride", {width: w, height: h, deviceScaleFactor: finger ? 2 : 1, mobile: finger});
    await b.send("Emulation.setTouchEmulationEnabled", {enabled: finger, maxTouchPoints: finger ? 5 : 1});
    await b.send("Page.navigate", {url: "about:blank"}); await b.send("Page.navigate", {url});
    await until(`document.querySelector(".tabs")`, 10000);
    if (await js(`innerWidth < 700`)) await b.evalJs(`(() => { const t = ${q("board.tab.chat")}; if (t && !t.classList.contains("sel")) t.click(); })()`);
    await until(`(() => { const f = ${FOUR}, o = ${ONE}; return f && o && [...f.querySelectorAll("img"), ...o.querySelectorAll("img")].filter(i => i.complete && i.naturalWidth).length === 5; })()`, 15000);
    for (let was = "", same = 0; same < 6;) { await sleep(300); const now = JSON.stringify(await js(BEHIND)); same = now === was ? same + 1 : 0; was = now; } // the chat has settled at its end after the load
  };
  const open = async (n, set = FOUR) => { await b.evalJs(`(() => { const p = ${set}.children[${n - 1}]; p.focus({preventScroll: true}); p.click(); })()`); await until(q("board.picViewer")); await sleep(150); };
  const is = (s, n) => !!s && s.count === `${n} of 4` && s.at === n && s.cur === n && s.zoom === 1;
  try {
    for (const [w, h] of [[390, 844], [834, 1194], [1194, 834]]) {
      const t = `${w}x${h}`; await load(w, h, true);
      const cx = w / 2, cy = Math.round(h / 2); let s;
      const behind = JSON.stringify(await js(BEHIND)); await open(1); s = await see();
      say(is(s, 1) && s.drawn.join() === "1,2" && s.said === "Picture 1 of 4: Picture from Claude" && s.focus === "pic-viewer-close", `${t}: a tap opens the first: "1 of 4", its neighbour drawn ahead, the focus on Close`, s);
      await swipe(cx + 100, cy, -Math.round(w * 0.45), 6, {stop: true}); s = await see();
      say(s.off < -w * 0.4 && s.cur === 1, `${t}: the picture follows the finger, its neighbour beside it`, s); await png(`swipe-${w}-mid.png`);
      await sleep(120); await touch("touchEnd", []); await sleep(420); s = await see();
      say(is(s, 2), `${t}: let go past a third, it moves on: "2 of 4"`, s); await png(`swipe-${w}-rest.png`);
      await swipe(cx + 40, cy, -Math.round(w * 0.2), 4); await sleep(420); s = await see(); say(is(s, 2), `${t}: a short slow pull springs back`, s);
      await swipe(cx + 40, cy, -70, 4, {ms: 60, hold: 0}); await sleep(420); s = await see(); say(is(s, 3), `${t}: a short flick moves on`, s);
      await swipe(cx + 40, cy, -70, 4, {ms: 60, hold: 0}); await sleep(420); s = await see(); say(is(s, 4) && s.drawn.join() === "3,4", `${t}: and on to the last`, s);
      await swipe(cx + 100, cy, -Math.round(w * 0.45), 0, {stop: true}); s = await see(); const gave = s.off; await touch("touchEnd", []); await sleep(420); s = await see();
      say(gave < -10 && gave > -w * 0.25 && is(s, 4), `${t}: past the last it gives ${-gave} px and returns`, {gave, s});
      for (const n of [3, 2, 1]) { await swipe(cx - 60, cy, Math.round(w * 0.4), -5, {hold: 0}); await sleep(420); s = await see(); say(is(s, n), `${t}: back to ${n}`, s); }
      await swipe(cx - 100, cy, Math.round(w * 0.45), 0, {stop: true}); const g1 = (await see()).off; await touch("touchEnd", []); await sleep(420); s = await see(); say(g1 > 10 && g1 < w * 0.25 && is(s, 1), `${t}: before the first it gives ${g1} px and returns`, {g1, s});
      // two flicks in a row, the second while the first still slides
      await swipe(cx + 40, cy, -80, 0, {ms: 60, hold: 0}); await sleep(60); await swipe(cx + 40, cy, -80, 0, {ms: 60, hold: 0}); await sleep(450); s = await see(); say(is(s, 3), `${t}: two quick flicks go two on`, s);
      await swipe(cx - 40, cy, 80, 0, {ms: 60, hold: 0}); await sleep(420);
      // slanted: sideways first never closes, however far down it then goes; down first never pages
      s = await see(); const top = s.top; await touch("touchStart", [{x: cx, y: cy}]); for (let i = 1; i <= 12; i++) { await touch("touchMove", [{x: cx - i * 8, y: cy + (i < 3 ? i * 3 : i * 20)}]); await sleep(16); }
      s = await see(); say(s.top === top && s.off < -60, `${t}: a slanted swipe that began sideways only pages`, s); await sleep(120); await touch("touchEnd", []); await sleep(420); s = await see(); say(!!s, `${t}: and does not close`, s);
      if (!is(s, 2)) { await swipe(cx - 40, cy, 80, 0, {ms: 60, hold: 0}); await sleep(420); }
      await touch("touchStart", [{x: cx, y: cy}]); for (let i = 1; i <= 8; i++) { await touch("touchMove", [{x: cx - (i < 3 ? 2 : i * 10), y: cy + i * 10}]); await sleep(16); }
      s = await see(); say(s.off === 0 && s.top > top + 60, `${t}: one that began downwards only pulls it down`, s); await touch("touchEnd", []); await sleep(300); s = await see(); say(is(s, 2) && s.top === top, `${t}: not far enough down, it returns`, s);
      // zoomed: a drag pans; at the edge the same drag stops; a further swipe goes on; the picture left is whole again
      await twice(cx, cy); s = await see(); say(s.zoom === 2.5, `${t}: a double tap zooms`, s);
      const wide = await js(`(() => { const i = document.querySelector(".pic-viewer-slide.cur img"); return i.offsetWidth * 2.5 > ${q("board.picViewer.stage")}.clientWidth + 90; })()`);
      if (wide) { await swipe(cx, cy, -40, 0, {hold: 0, ms: 60}); await sleep(300); const z = await see(); say(z.cur === 2 && z.off === 0 && z.t !== s.t, `${t}: zoomed, a sideways flick pans it and goes nowhere`, z); }
      for (let k = 0; k < 6 && (await see()).cur === 2; k++) { const before = (await see()).t; await swipe(cx + w * 0.3, cy, -Math.round(w * 0.6), 0, {hold: 120}); await sleep(420); const now = await see(); if (now.cur === 2 && now.t === before) break; if (now.cur === 3) say(k > 0 || !wide, `${t}: zoomed: the edge first, then on (swipe ${k + 1})`, now); }
      s = await see(); say(is(s, 3), `${t}: from the zoomed picture's edge a further swipe goes on, and the next opens whole`, s);
      await swipe(cx - 60, cy, Math.round(w * 0.45), 0); await sleep(450); s = await see(); say(is(s, 2), `${t}: the picture left zoomed is whole again`, s);
      await swipe(cx + 60, cy, -100, 0, {stop: true}); await touch("touchStart", [{x: cx - 40, y: cy}, {x: cx + 60, y: cy + 60}]); await sleep(30); await touch("touchMove", [{x: cx - 42, y: cy}, {x: cx + 62, y: cy + 61}]); await sleep(30); await touch("touchEnd", []); await sleep(450); s = await see(); say(is(s, 2), `${t}: a second finger halfway: the same picture, whole`, s);
      const after = await js(BEHIND); say(JSON.stringify(after) === behind, `${t}: the chat and the panels behind never moved`, {before: JSON.parse(behind), after});
      const sides = await js(`["prev", "next"].map(d => { const r = document.querySelector('[data-testid="board.picViewer.' + d + '"]').getBoundingClientRect(); return Math.round(r.width); })`); say(sides.every(x => x <= 1), `${t}: no side buttons over the picture under a finger`, sides);
      await swipe(cx, cy - 60, 4, 220); say(await until(`!${q("board.picViewer")}`, 1500), `${t}: a swipe down closes it`); await sleep(200);
      await open(3); s = await see(); say(is(s, 3) && s.drawn.join() === "2,3,4", `${t}: a tap on the third opens at "3 of 4"`, s);
      const c = await mid(q("board.picViewer.close")); await tap(c.x, c.y); await until(`!${q("board.picViewer")}`, 1500); say(await js(`document.activeElement === ${FOUR}.children[2]`), `${t}: Close gives the focus back to the picture`);
      // one picture alone: as before
      await open(1, ONE); s = await see(); await png(`one-${w}.png`); say(s.count === "" && s.said === "" && !s.prev && !s.next, `${t}: one alone has no count and no side buttons`, s);
      await swipe(cx + 80, cy, -Math.round(w * 0.4), 0, {stop: true}); s = await see(); say(s.off === 0 && /translate\(0px, 0px\)/.test(s.t || "translate(0px, 0px)"), `${t}: and does not move sideways`, s); await touch("touchEnd", []); await sleep(250);
      await swipe(cx, cy - 60, 0, 220); say(await until(`!${q("board.picViewer")}`, 1500), `${t}: a swipe down closes it`); await sleep(200);
    }
    // the message box's own pictures, on the phone
    await load(390, 844, true);
    const doc = await b.send("DOM.getDocument", {depth: -1}), inp = await b.send("DOM.querySelector", {nodeId: doc.root.nodeId, selector: '[data-testid="ai.chat.attach"] input[type="file"]'});
    await b.send("DOM.setFileInputFiles", {nodeId: inp.nodeId, files: files.slice(0, 2)});
    await until(`document.querySelectorAll(".shot-tray .shot-open img").length === 2`); await sleep(1200);
    const tile = await mid(`document.querySelectorAll(".shot-tray .shot-open")[1]`); await png("tray-tiles-390.png"); await tap(tile.x, tile.y); // its very middle: never the take-off
    await until(q("board.picViewer.img")); await sleep(200);
    let s = await see(); const size = await js(`(() => { const i = ${q("board.picViewer.img")}; return [i.naturalWidth, i.naturalHeight]; })()`); await png("tray-390.png");
    say(s.count === "2 of 2" && s.said === "Picture 2 of 2: Picture to send" && size.join() === "900,1700", "the message box's pictures: a tap on the second: 2 of 2, whole and not the small copy", {s, size});
    await swipe(130, 420, 180, 0); await sleep(420); s = await see(); say(s.count === "1 of 2" && s.at === 1, "and a swipe goes back to the first", s);
    await b.evalJs(`${q("board.picViewer.close")}.click()`); await b.evalJs(`[...document.querySelectorAll(".shot-remove")].forEach(x => x.click())`);
    // a mouse and a keyboard
    await load(1280, 800, false); await open(1); s = await see();
    const next = await mid(q("board.picViewer.next")); say(is(s, 1) && !s.prev && s.next && next.w === 44 && next.h === 44, "1280: a 44 px button at the right, none at the left on the first", {s, next});
    await click(next.x, next.y); await sleep(420); s = await see(); say(is(s, 2) && s.prev && s.next, "1280: a click moves on", s); await png("swipe-1280.png");
    await press("ArrowRight", 39); await sleep(420); s = await see(); say(is(s, 3), "1280: the right arrow moves on", s);
    await b.evalJs(`${q("board.picViewer.next")}.focus()`); await press("Enter", 13); await b.evalJs(`document.activeElement.id === "pic-viewer-next" && ${q("board.picViewer.next")} && ${q("board.picViewer.next")}.click()`); await sleep(420); s = await see(); say(is(s, 4) && !s.next && s.focus === "pic-viewer", "1280: on the last the right button is gone and the focus is on the viewer itself", s);
    await press("Enter", 13); await sleep(300); s = await see(); say(is(s, 4), "1280: one Enter more does nothing", s);
    await press("ArrowRight", 39); await sleep(300); s = await see(); say(is(s, 4), "1280: the right arrow at the last does nothing", s);
    await press("ArrowLeft", 37); await sleep(420); s = await see(); say(is(s, 3), "1280: the left arrow goes back", s);
    await b.send("Input.dispatchMouseEvent", {type: "mousePressed", x: 800, y: 420, button: "left", clickCount: 1}); for (let i = 1; i <= 12; i++) { await b.send("Input.dispatchMouseEvent", {type: "mouseMoved", x: 800 - i * 45, y: 420, button: "left", buttons: 1}); await sleep(16); } await sleep(120); await b.send("Input.dispatchMouseEvent", {type: "mouseReleased", x: 260, y: 420, button: "left", clickCount: 1}); await sleep(420); s = await see(); say(is(s, 4), "1280: a drag with the mouse moves on too", s);
    await b.send("Emulation.setEmulatedMedia", {features: [{name: "prefers-reduced-motion", value: "reduce"}]}); await press("ArrowLeft", 37); s = await see(); say(is(s, 3), "1280: reduced motion: the next picture is there at once, no slide", s);
    await press("Escape", 27); say(await until(`!${q("board.picViewer")}`, 1500), "1280: Escape closes it");
    const bad = b.events.filter(e => e.method === "Runtime.exceptionThrown" || (e.method === "Log.entryAdded" && /Content Security/.test(e.params.entry.text))); say(bad.length === 0, "no error in the page", bad.slice(0, 2));
  } finally { await b.close(); fs.rmSync(dir, {recursive: true, force: true}); }
  console.log(failed ? `${failed} FAILED` : "all ok");
  return failed;
}

if (process.argv[1] && path.resolve(process.argv[1]) === new URL(import.meta.url).pathname) {
  const port = +process.argv[2];
  if (!port || port === 8787) { console.error("shots.mjs needs a throwaway bridge's port (never 8787)"); process.exit(1); }
  if (process.argv[3] === "--csp") await csp(port);
  else if (process.argv[3] === "--keys") process.exit(await keysRun(port) ? 1 : 0);
  else if (process.argv[3] === "--tabs") process.exit(await tabsRun(port) ? 1 : 0);
  else if (process.argv[3] === "--transcript") process.exit(await transcriptRun(port, process.argv[4] || "shots") ? 1 : 0);
  else if (process.argv[3] === "--swipe") process.exit(await swipeRun(port, process.argv[4] || "shots") ? 1 : 0);
  else if (process.argv[3] === "--check") process.exit(await check(port) ? 1 : 0);
  else if (process.argv[3] === "--stack") process.exit(await stackRun(port, process.argv[4] || "shots") ? 1 : 0);
  else if (process.argv[3] === "--narrow") process.exit(await narrowRun(port, process.argv[4] || "shots") ? 1 : 0);
  else if (process.argv[3] === "--focus") process.exit(await focusRun(port, process.argv[4] || "shots") ? 1 : 0);
  else if (process.argv[3] === "--composer") process.exit(await composerRun(port, process.argv[4] || "shots") ? 1 : 0);
  else if (process.argv[3] === "--touch") process.exit(await touchRun(port, process.argv[4] || "shots") ? 1 : 0);
  else if (process.argv[3] === "--diff") process.exit(await diffRun(port, process.argv[4] || "shots") ? 1 : 0);
  else if (process.argv[3] === "--history") process.exit(await historyRun(port, process.argv[4] || "shots", process.argv[5] || undefined) ? 1 : 0);
  else if (process.argv[3] === "--todos") process.exit(await todosRun(port, process.argv[4] || "shots") ? 1 : 0);
  else if (process.argv[3] === "--phone-cards") process.exit(await phoneCardsRun(port, process.argv[4] || "shots", process.argv[5] === "--relay" ? +process.argv[6] : 0) ? 1 : 0);
  else if (process.argv[3] === "--phone-nits") process.exit(await phoneNitsRun(port, process.argv[4] || "shots", process.argv[5] === "--relay" ? +process.argv[6] : 0) ? 1 : 0);
  else if (process.argv[3] === "--phone-left") process.exit(await phoneLeftRun(port, process.argv[4] || "shots", process.argv[5] === "--relay" ? +process.argv[6] : 0) ? 1 : 0);
  else if (process.argv[3] === "--pacing") process.exit(await pacingRun(port, process.argv[4] || "shots", +process.argv[6], process.argv[7] === "--before") ? 1 : 0);
  else if (process.argv[3] === "--pair-relay") { // #2010: pair a browser on this page bridge with relay-dev.mjs's Mac, print where it landed
    const b = await launch(); try { console.log(await pairRelay(b, port, +process.argv[4])); } finally { await b.close(); }
  }
  else if (process.argv[3] === "--scroll") process.exit(await scrollRun(port, process.argv[4] || "shots") ? 1 : 0);
  else if (process.argv[3] === "--tickets") process.exit(await ticketsRun(port, process.argv[4] || "shots") ? 1 : 0);
  else if (process.argv[3] === "--reply") process.exit(await replyRun(port, process.argv[4] || "shots") ? 1 : 0);
  else if (process.argv[3] === "--rows") process.exit(await rowsRun(port, process.argv[4] || "shots") ? 1 : 0);
  else if (process.argv[3] === "--autofix") process.exit(await autofixShots(port, process.argv[4] || "shots") ? 1 : 0);
  else if (process.argv[3] === "--dictation") process.exit(await dictationRun(port, process.argv[4] || "shots", process.argv.slice(5)) ? 1 : 0);
  else if (process.argv[3] === "--tidy") process.exit(await tidyRun(port, process.argv[4] || "shots", process.argv[5] === "--baseline" ? process.argv[6] : null) ? 1 : 0);
  else if (process.argv[3] === "--worktab") process.exit(await worktabRun(port, process.argv[4] || "shots", process.argv[5] === "--baseline" ? process.argv[6] : null) ? 1 : 0);
  else if (process.argv[3] === "--topbar") process.exit(await topbarRun(port, process.argv[4] || "shots") ? 1 : 0);
  else if (process.argv[3] === "--capture") process.exit(await captureRun(port, process.argv[4] || "shots") ? 1 : 0);
  else if (process.argv[3] === "--capture-draw") process.exit(await captureDrawRun(port, process.argv[4] || "shots", process.argv[5] === "rest") ? 1 : 0);
  else if (process.argv[3] === "--capture-web") process.exit(await captureWebRun(port, process.argv[4] || "shots") ? 1 : 0);
  else if (process.argv[3] === "--workbar") process.exit(await workbarRun(port, process.argv[4] || "shots") ? 1 : 0);
  else if (process.argv[3] === "--uploads") process.exit(await uploadsRun(port, process.argv[4] || "shots", process.argv[5] === "--relay" ? +process.argv[6] : 0) ? 1 : 0);
  else if (process.argv[3] === "--keyboard") process.exit(await keyboardRun(port, process.argv[4] || "shots") ? 1 : 0);
  else if (process.argv[3] === "--dock")process.exit(await dockRun(port, process.argv[4] || "shots") ? 1 : 0);
  else await shots(port, process.argv[3] || "shots", (process.argv[4] || WIDTHS.join(",")).split(",").map(Number), (process.argv[5] || Object.keys(STATES).slice(0, 4).join(",")).split(","));
  process.exit(0);
}
