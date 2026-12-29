// board/tools/show-in-chat.mjs (to-do #3877): Show in chat on an opened to-do. Starts a THROWAWAY bridge (its own port and
// temp state dir; never 8787 or 8788) with 40 made-up days of chat written before it starts, and walks it in headless
// Chrome at 390 x 844 and 1024 x 768 under a finger and 1440 x 900 with a mouse:
//   the button is beside Reply and on screen; it lands on a note weeks back, marked, with its way back; the way back opens
//   the to-do again; "message #n" goes to his message; a message that is gone is said in words and nothing else moves.
//   node board/tools/show-in-chat.mjs [port=24688] [out dir=show-in-chat-shots] [--serve]
// Exit 1 on a failure. --serve: the seeded bridge alone, for a reviewer to walk.
import {spawn} from "node:child_process";
import fs from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {launch} from "./shots.mjs";
import {pngOf} from "./seed.mjs";

const args = process.argv.slice(2).filter(a => !a.startsWith("--"));
const port = +(args[0] || 24688), out = path.resolve(args[1] || "show-in-chat-shots");
if (port === 8787 || port === 8788) { console.error("show-in-chat.mjs never runs on a live bridge's port"); process.exit(1); }
const RUN = fileURLToPath(new URL("../../tests/helpers/run-bridge.mjs", import.meta.url));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const dir = fs.mkdtempSync(path.join(tmpdir(), "nr-showchat-"));
let child = null;
process.on("exit", () => { try { if (child && child.exitCode === null) child.kill("SIGKILL"); } catch {} try { fs.rmSync(dir, {recursive: true, force: true}); } catch {} });
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => process.exit(0));

const TOPICS = ["the harbour scene", "the title screen", "this week's chart", "the settings page", "the map of the old town", "the garden scene", "the menu", "the list"];
const OLD = 300, GONE = 500; // his message and Claude's note of 30-odd days back; a message that was taken out of the archive
function seed() {
  const state = path.join(dir, "jobs", "state"), now = Date.now(), DAY = 86400000, total = 3000, msgs = [], notes = [];
  for (const d of ["shots", "images", "archive"]) fs.mkdirSync(path.join(state, d), {recursive: true});
  const pics = [[480, 320], [360, 480], [640, 400]].map(([w, h], i) => { const id = "img_look000" + (i + 1); fs.writeFileSync(path.join(state, "images", id + ".png"), pngOf(w, h)); return {id, w, h}; });
  const names = ["2026-01-02T03-04-05-001Z.png", "2026-01-02T03-04-05-002Z.png"]; names.forEach((n, i) => fs.writeFileSync(path.join(state, "shots", n), pngOf(390, 300 + i * 200)));
  for (let i = 0; i < total; i++) {
    const t = Math.round(now - (total - i) * (40 * DAY / total) - 60000), topic = TOPICS[(i * 7) % TOPICS.length];
    if (i % 3 === 0) {
      const id = msgs.length + 1;
      msgs.push({id, t, receivedAt: t, app: "chat", acked: t, deliveredAt: t, readAt: t, answered: t, device: "board", shot: null,
        text: id === OLD ? "The header jumps when I scroll. Look at these two." + names.map(n => `\n(screenshot: ${path.join(state, "shots", n)})`).join("") : `Can you look at ${topic}?`});
    } else {
      const id = notes.length + 1;
      notes.push({id, t, app: "chat", from: "terminal", text: id === OLD ? "Three looks for the title screen: the plain one, the night one and the one with the moon. Which do you like?" : `Worked on ${topic}. Nothing waits on you.`, ...(id === OLD ? {images: pics} : {})});
    }
  }
  const put = (name, key, rows) => {
    fs.writeFileSync(path.join(state, name + ".json"), JSON.stringify({last: rows.length, [key]: rows.slice(-200)}));
    const by = {}; for (const r of rows.slice(0, -200)) if (!(key === "msgs" && r.id === GONE)) (by[new Date(r.t).toISOString().slice(0, 7)] ||= []).push(JSON.stringify(r));
    for (const [m, l] of Object.entries(by)) fs.writeFileSync(path.join(state, "archive", `${name}-${m}.jsonl`), l.join("\n") + "\n");
  };
  put("terminal", "msgs", msgs); put("inbox", "notes", notes);
  const row = (id, title, o) => ({id, title, kind: "for-you", created: now - 3600000 * (20 - id), done: false, app: "chat", rev: id, detail: "Made up for this walk. It says what is wanted and why.", ...o});
  const todos = [
    row(1, "Pick a look for the title screen", {note: OLD, images: pics, from: {app: "chat", at: now, msg: OLD}}),
    row(2, "The header must not jump when the page scrolls", {from: {app: "chat", at: now, msg: OLD}}), // its pictures come at startup
    row(3, "Bring the old map back", {from: {app: "chat", at: now, msg: GONE}}),
    row(4, "Sign in to the store", {}),
    row(5, "Say whether the new chart is right", {note: notes.length - 1}),
    ...Array.from({length: 9}, (_, i) => row(6 + i, `Look at ${TOPICS[i % TOPICS.length]} again`, {from: {app: "chat", at: now, msg: 990 + i}})),
  ];
  fs.writeFileSync(path.join(state, "todos.json"), JSON.stringify({last: todos.length, next: todos.length, todos}));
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
  const url = `http://127.0.0.1:${port}/board/#/todos`;
  if (process.argv.includes("--serve")) { console.log(`board: ${url}`); await new Promise(() => {}); }
  fs.mkdirSync(out, {recursive: true});
  const b = await launch(), ev = s => b.evalJs(s);
  const shot = async name => { const s = await b.send("Page.captureScreenshot", {format: "png"}); fs.writeFileSync(path.join(out, name + ".png"), Buffer.from(s.data, "base64")); };
  const waitFor = async (expr, ms = 15000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr).catch(() => false)) return Date.now() - t0 || 1; await sleep(30); } return 0; };
  const id = t => `document.querySelector('[data-testid="${t}"]')`;
  try {
    for (const [w, h, touch, name] of [[390, 844, true, "iphone"], [1024, 768, true, "ipad"], [1440, 900, false, "desktop"]]) {
      const tap = async t => { // where the element is, on screen and on top
        await ev(`(${id(t)}?.scrollIntoView({block: "center"}), true)`); await sleep(120);
        const r = await ev(`(() => { const e = ${id(t)}; if (!e) return null; const q = e.getBoundingClientRect(), x = q.left + q.width / 2, y = q.top + q.height / 2, over = document.elementFromPoint(x, y); return {x, y, w: q.width, h: q.height, ok: !!over && (e === over || e.contains(over))}; })()`);
        if (!r || !r.ok) { check(false, `${name}: a tap reaches ${t} ${JSON.stringify(r)}`); return r; }
        if (touch) { await b.send("Input.dispatchTouchEvent", {type: "touchStart", touchPoints: [{x: r.x, y: r.y}]}); await sleep(30); await b.send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []}); }
        else for (const type of ["mousePressed", "mouseReleased"]) await b.send("Input.dispatchMouseEvent", {type, x: r.x, y: r.y, button: "left", clickCount: 1});
        return r;
      };
      const inView = s => `(() => { const e = ${s}; if (!e || !e.getClientRects().length) return false; const q = e.getBoundingClientRect(); return q.bottom > 0 && q.top < innerHeight && q.left >= 0 && q.right <= innerWidth + 1; })()`;
      const landed = k => `(() => { const e = document.querySelector(".landed"); return !!e && e.id === "row-${k}" && ${inView('document.querySelector(".landed")')}; })()`;
      await b.send("Emulation.setDeviceMetricsOverride", {width: w, height: h, deviceScaleFactor: 2, mobile: touch});
      await b.send("Emulation.setTouchEmulationEnabled", {enabled: touch, maxTouchPoints: touch ? 5 : 1});
      await b.send("Page.navigate", {url: "about:blank"});
      await b.send("Storage.clearDataForOrigin", {origin: `http://127.0.0.1:${port}`, storageTypes: "all"});
      await b.send("Page.navigate", {url});
      check(await waitFor(`!!${id("ai.todos.open.1")}`), `${name}: the to-dos are drawn`);
      await sleep(500);
      // he was reading somewhere up the chat: that place, put back when Chat opens again, must not win over the message
      await ev(`(location.hash = "#/chat", true)`); await waitFor(`${id("ai.chat.log")}?.scrollHeight > 1000`); await sleep(500);
      await b.send("Input.dispatchMouseEvent", {type: "mouseWheel", x: 180, y: Math.round(h / 2), deltaX: 0, deltaY: -900}); await sleep(900);
      await ev(`(location.hash = "#/todos", true)`); await waitFor(inView(id("ai.todos.open.1"))); await sleep(300);
      await tap("ai.todos.open.1"); await sleep(600);
      check(await waitFor(`document.querySelectorAll('[data-testid="ai.todos.images.1"] img').length === 3`), `${name}: the note's three pictures are on the row`);
      await ev(`(${id("ai.todos.row.1")}.scrollIntoView({block: "start"}), true)`); await sleep(200); await shot(name + "-1-open");
      const place = await ev(`(() => { const a = ${id("ai.todos.chat.1")}?.getBoundingClientRect(), r = ${id("ai.todos.reply.1")}.getBoundingClientRect(); return a && {h: a.height, gap: Math.round(r.left - a.right), line: Math.abs((a.top + a.bottom) / 2 - (r.top + r.bottom) / 2)}; })()`);
      check(place && place.line < 8 && place.gap < 40 && place.gap >= 0 && (!touch || place.h >= 44), `${name}: Show in chat is beside Reply ${JSON.stringify(place)}`);
      check(await ev(`document.documentElement.scrollWidth <= innerWidth`), `${name}: nothing is wider than the screen`);
      const lanes = () => ev(`[...document.querySelectorAll('[data-testid^="ai."][data-testid$=".pane"]')].filter(e => e.getClientRects().length).map(e => e.dataset.testid).join()`), lanes0 = await lanes();
      const t0 = Date.now(); await tap("ai.todos.chat.1");
      check(await waitFor(landed(`note-${OLD}`), 30000), `${name}: it lands on a note 30 days back, marked, after ${Date.now() - t0} ms`);
      await sleep(name === "iphone" ? 7500 : 900); check(await ev(landed(`note-${OLD}`)), `${name}: and stays there, marked`); await shot(name + "-2-in-chat");
      const back = await tap("ai.chat.todo.back");
      check(back && back.h >= (touch ? 44 : 28), `${name}: the way back is over it`);
      check(await waitFor(`${inView(id("ai.todos.row.1"))} && !!${id("ai.todos.info.1")}`), `${name}: it leads to the opened to-do`);
      check(await ev(`!${id("ai.chat.todo.back")}`), `${name}: and is gone then`);
      await sleep(400); await shot(name + "-3-back"); check(await lanes() === lanes0, `${name}: the lanes are as they were: ${lanes0}`);
      await tap("ai.todos.info.msglink.1");
      check(await waitFor(landed(`msg-${OLD}`), 30000), `${name}: "message #${OLD}" lands on his message`);
      await sleep(400); await shot(name + "-4-message");
      await tap("ai.chat.todo.back"); await waitFor(inView(id("ai.todos.row.1"))); await tap("ai.todos.open.1");
      await tap("ai.todos.open.2"); check(await waitFor(`document.querySelectorAll('[data-testid="ai.todos.images.2"] img').length === 2`), `${name}: a to-do from his message shows his two pictures`);
      await sleep(300); await shot(name + "-5-from-him"); await tap("ai.todos.open.2");
      await tap("ai.todos.open.3"); await sleep(400);
      const before = await ev(`location.hash`); await tap("ai.todos.chat.3");
      check(await waitFor(`${id("board.rowNote")}?.textContent === "Not found: message #${GONE} is no longer in this chat."`, 30000), `${name}: a message that is gone is said: "${await ev(`${id("board.rowNote")}?.textContent`)}"`);
      check(await ev(`location.hash`) === before, `${name}: and he stays at the to-do`); await shot(name + "-6-gone"); await tap("ai.todos.open.3");
      await tap("ai.todos.open.4"); await sleep(200); check(await ev(`!${id("ai.todos.chat.4")}`), `${name}: a to-do from nowhere has no button`); await tap("ai.todos.open.4");
    }
  } finally { await b.close(); }
  console.log(fails.length ? `${fails.length} failed` : "all ok");
  process.exitCode = fails.length ? 1 : 0;
}
main().then(() => process.exit(), e => { console.error(e); process.exit(1); });
