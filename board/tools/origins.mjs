// board/tools/origins.mjs (story #625): Chat with made-up messages from four apps on three devices. Starts a THROWAWAY
// bridge (its own port and temp state dir; never 8787 or 8788) and walks it in headless Chrome, 1280 x 860 with a mouse,
// 375 x 812 and 1194 x 834 under a finger: each message says its app and device; the filter narrows to several at once with
// Claude's answers, says what it holds back, and is there again after a reload; a device renamed in Settings is renamed
// everywhere; an app left out of the chat takes its answers along.
//   node board/tools/origins.mjs [port=24625] [out dir=origins-shots] [--serve]
// Exit 1 on a failure. --serve: the seeded bridge alone, for a reviewer to walk.
import {spawn} from "node:child_process";
import fs from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {launch} from "./shots.mjs";

const args = process.argv.slice(2).filter(a => !a.startsWith("--"));
const port = +(args[0] || 24625), out = path.resolve(args[1] || "origins-shots");
if (port === 8787 || port === 8788) { console.error("origins.mjs never runs on a live bridge's port"); process.exit(1); }
const RUN = fileURLToPath(new URL("../../tests/helpers/run-bridge.mjs", import.meta.url));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const dir = fs.mkdtempSync(path.join(tmpdir(), "nr-origins-"));
let child = null;
process.on("exit", () => { try { if (child && child.exitCode === null) child.kill("SIGKILL"); } catch {} try { fs.rmSync(dir, {recursive: true, force: true}); } catch {} });
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => process.exit(0));

const MAC = {device: "Sam's MacBook Pro", kind: "Mac"}, STUDIO = {device: "Studio Mac", kind: "Mac"}, PHONE = {device: "Sams-iPhone", kind: "iPhone"};
const app = (id, appName, version, at, label) => ({road: "app", label, app: id, appName, version, ...at});
const FROM = {
  tuneMac: app("tune-lab", "Tune Lab Dev", "1.2 (34)", MAC, "Mac app"), tuneStudio: app("tune-lab", "Tune Lab", "1.1 (30)", STUDIO, "Mac app"), kitesPhone: app("kites", "Kite Maps", "3.0 (7)", PHONE, "iPhone"),
  boardPhone: app("chat", "Roundhouse Dev", "2.4 (210)", PHONE, "iPhone"), web: {road: "web", label: "Web", ...MAC}, webStudio: {road: "web", label: "Web", ...STUDIO},
  old: {road: "app", label: "Mac app", name: "sams-macbook-pro.local"}, older: undefined,
};
const TALK = [ // where, his words, Claude's answer
  ["older", "Can you tidy up the notes from last week?", "Done: one page, newest first."],
  ["old", "The play button is too small", "It is 44 px now, in the next version."],
  ["web", "What is waiting for me?", "Two to-dos: try the new map, and pick a colour for the header."],
  ["tuneMac", "The metronome is late after I change the speed", "Found it: the first beat kept the old speed. It's a to-do now, with your version in it."],
  ["tuneMac", "Also the wheel jumps two steps", "Added to the same to-do."],
  ["boardPhone", "How far is the map?", "The tiles load; the search is next. About an hour."],
  ["kitesPhone", "The wind arrow points the wrong way here", "It showed where the wind goes, not where it comes from. Fixed."],
  ["tuneStudio", "Saving took ten seconds on this one", "This Mac saves to a slow disk. The app now saves in the background."],
  ["webStudio", "Show me the header in green", "Here you go: green, with the old one beside it."],
  ["kitesPhone", "Much better, thanks", "Good. It goes out with the next version."],
  ["web", "Install the map on my phone when it is ready", "Will do, and I'll tell you here."],
];
function seed() {
  const state = path.join(dir, "jobs", "state"), now = Date.now(), msgs = [], notes = [];
  fs.mkdirSync(state, {recursive: true});
  TALK.forEach(([where, text, answer], i) => {
    const t = now - (TALK.length - i) * 7 * 60000, id = i + 1, origin = FROM[where];
    msgs.push({id, t, receivedAt: t, app: "chat", acked: true, deliveredAt: t, readAt: t, answered: id, device: origin && origin.road === "web" ? "board" : "made-up", ...(origin ? {origin} : {}), text, shot: null});
    notes.push({id, t: t + 60000, app: "chat", from: "terminal", text: answer, replyTo: {kind: "msg", id, snippet: text.slice(0, 80), who: "You"}});
  });
  fs.writeFileSync(path.join(state, "terminal.json"), JSON.stringify({last: msgs.length, msgs}));
  fs.writeFileSync(path.join(state, "inbox.json"), JSON.stringify({last: notes.length, notes}));
}
const startBridge = () => new Promise((ok, bad) => {
  const c = spawn(process.execPath, [RUN, "--no-claude", "--web", "none", "--port", String(port), "--jobs-dir", path.join(dir, "jobs")], {env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", BRIDGE_MAC_NAME: MAC.device}, stdio: ["ignore", "pipe", "pipe"]});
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
  const waitFor = async (expr, ms = 12000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr).catch(() => false)) return true; await sleep(50); } return false; };
  const q = t => `[...document.querySelectorAll('[data-testid="${t}"]')].find(e => e.getClientRects().length)`;
  const press = async t => {
    const r = await ev(`(() => { const e = ${q(t)}; if (!e) return null; e.scrollIntoView({block: "nearest"}); const c = e.getBoundingClientRect(), x = c.left + c.width / 2, y = c.top + c.height / 2, o = document.elementFromPoint(x, y); return {x, y, h: c.height, w: c.width, on: !!o && (o === e || e.contains(o))}; })()`);
    if (!r || !r.on) { check(false, `${t} can be pressed (${JSON.stringify(r)})`); return r; }
    for (const type of ["mousePressed", "mouseReleased"]) await b.send("Input.dispatchMouseEvent", {type, x: r.x, y: r.y, button: "left", clickCount: 1});
    await sleep(250); return r;
  };
  const said = () => ev(`[...document.querySelectorAll('[data-testid^="ai.chat.msg."][data-testid$=".origin"]')].map(e => e.textContent)`);
  const bubbles = () => ev(`document.querySelectorAll('[data-testid="ai.chat.log"] .bubble').length`);
  const drawn = n => waitFor(`document.querySelectorAll('[data-testid="ai.chat.log"] .bubble').length ${n}`);
  try {
    for (const [w, h, touch, name] of [[1280, 860, false, "desktop"], [375, 812, true, "phone"], [1194, 834, true, "ipad"]]) {
      await b.send("Emulation.setDeviceMetricsOverride", {width: w, height: h, deviceScaleFactor: 2, mobile: touch});
      await b.send("Emulation.setTouchEmulationEnabled", {enabled: touch, maxTouchPoints: touch ? 5 : 1});
      await b.send("Page.navigate", {url: "about:blank"}); await b.send("Storage.clearDataForOrigin", {origin: `http://127.0.0.1:${port}`, storageTypes: "all"});
      await b.send("Page.navigate", {url});
      check(await drawn(">= 22"), `${name}: the chat is drawn`); await sleep(500);
      const all = await said();
      check(all.includes("Tune Lab Dev · MacBook Pro") && all.includes("Web · Studio Mac") && all.includes("Roundhouse Dev · iPhone") && all.includes("Mac app · MacBook Pro") && all.length === {desktop: 10, phone: 11, ipad: 12}[name], `${name}: each message says where it is from: ${all.join(" | ")}`);
      check(await ev(`document.documentElement.scrollWidth <= innerWidth`), `${name}: nothing is wider than the screen`);
      await shot(name + "-chat");
      const btn = name === "phone" ? "board.tabs.chat.from" : "board.lane.chat.from", r = await press(btn);
      check(r && (!touch || (r.h >= 44 && (r.w >= 44 || name === "ipad"))), `${name}: Filter is a button of ${r && Math.round(r.w)} x ${r && Math.round(r.h)}`);
      await shot(name + "-menu");
      check(await waitFor(`document.activeElement.closest(".from-menu")`), `${name}: the focus goes into the opened filter`);
      await press("ai.chat.from.app.Tune Lab Dev"); check(await ev(`document.activeElement.dataset.testid === "ai.chat.from.app.Tune Lab Dev"`), `${name}: a picked chip keeps the focus`); check(await drawn("=== 4"), `${name}: one app, with its answers (${await bubbles()})`);
      await press("ai.chat.from.app.Kite Maps"); check(await drawn("=== 8"), `${name}: two apps (${await bubbles()})`);
      await press("ai.chat.from.device.sams-iphone"); check(await drawn("=== 4"), `${name}: and one device (${await bubbles()})`);
      await press("ai.chat.from.close"); check(await waitFor(`document.activeElement.classList.contains("from-btn")`), `${name}: closed, the focus is back on its button`);
      check(/^Only Kite Maps or Tune Lab Dev on iPhone$/.test(await ev(`document.querySelector(".from-what").textContent`)), `${name}: it says so: "${await ev(`document.querySelector(".from-what").textContent`)}"`);
      await fetch(`http://127.0.0.1:${port}/v1/inbox`, {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify({text: "The map is ready.", app: "chat"})});
      check(await waitFor(`/1 new not shown/.test(document.querySelector(".from-bar").textContent)`), `${name}: what comes meanwhile and is not shown is counted`);
      await shot(name + "-filtered");
      await b.send("Page.reload"); check(await waitFor(`!!document.querySelector(".from-bar")`) && await drawn("=== 4"), `${name}: the choice is kept over a reload`);
      // what he sends from here is shown all the same
      await ev(`(document.getElementById("composer").focus(), true)`); await b.send("Input.insertText", {text: "Sent while filtered " + name}); await sleep(200);
      if (touch) await press("ai.chat.send"); else { for (const type of ["keyDown", "keyUp"]) await b.send("Input.dispatchKeyEvent", {type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13}); }
      await sleep(2500); check(await ev(`document.querySelector('[data-testid="ai.chat.log"]').textContent.includes("Sent while filtered ${name}")`), `${name}: his own message from here stays in sight`);
      await ev("(document.activeElement.blur(), true)"); await sleep(200);
      await press("ai.chat.from.all"); check(await drawn(">= 23") && !(await ev(`!!document.querySelector(".from-bar")`)), `${name}: Show all`);
      check((await said()).at(-1) === "Web · MacBook Pro", `${name}: the web board's own message names this Mac: ${(await said()).at(-1)}`);
      // Settings: a name, and an app left out
      await press(btn); await press("ai.chat.from.settings"); await waitFor(`!!${q("board.origins")}`); await sleep(400); await shot(name + "-settings");
      await press("board.origins.rename.sams-iphone"); await waitFor(`document.activeElement === ${q("board.origins.name")}`); await ev(`(${q("board.origins.name")}.select(), true)`); await b.send("Input.insertText", {text: "Pocket " + name}); await sleep(100); await shot(name + "-rename"); await press("board.origins.save");
      check(await waitFor(`[...document.querySelectorAll(".origin")].some(e => e.textContent === "Kite Maps · Pocket ${name}")`), `${name}: the new name is on its messages`);
      const key = async (k, c) => { for (const type of ["keyDown", "keyUp"]) await b.send("Input.dispatchKeyEvent", {type, key: k, code: k, windowsVirtualKeyCode: c, ...(k === "Enter" && type === "keyDown" ? {text: "\r"} : {})}); await sleep(300); };
      await press("board.origins.rename.studio-mac"); await waitFor(`document.activeElement === ${q("board.origins.name")}`); await ev(`(${q("board.origins.name")}.select(), true)`); await b.send("Input.insertText", {text: "macbook pro"}); await key("Enter", 13);
      check(/another device is named/.test(await ev(`${q("board.origins.error")}?.textContent || ""`)), `${name}: Enter saves; a name another device has is refused in words`); await shot(name + "-twice");
      await key("Escape", 27); check(await ev(`!${q("board.origins.name")} && !!${q("board.origins")} && document.activeElement.dataset.testid === "board.origins.rename.studio-mac"`), `${name}: Escape gives up the name only, the focus back on Rename`);
      const before = await bubbles();
      await ev(`(document.querySelector('[data-testid="board.origins.app.Kite Maps"] input').click(), true)`);
      check(await waitFor(`document.querySelectorAll('[data-testid="ai.chat.log"] .bubble').length === ${before - 4}`), `${name}: an app left out takes its messages and their answers along`);
      await shot(name + "-left-out");
      await ev(`(document.querySelector('[data-testid="board.origins.app.Kite Maps"] input').click(), true)`); check(await drawn("=== " + before), `${name}: and back`);
      await press("board.origins.rename.sams-iphone"); await waitFor(`document.activeElement === ${q("board.origins.name")}`); await ev(`(${q("board.origins.name")}.select(), true)`); await b.send("Input.dispatchKeyEvent", {type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8}); await sleep(100); await press("board.origins.save");
      check(await waitFor(`[...document.querySelectorAll(".origin")].some(e => e.textContent === "Kite Maps · iPhone")`), `${name}: an empty name gives its own back`);
    }
  } finally { await b.close(); }
  console.log(fails.length ? `${fails.length} failed` : "all ok");
  process.exitCode = fails.length ? 1 : 0;
}
main().then(() => process.exit(), e => { console.error(e); process.exit(1); });
