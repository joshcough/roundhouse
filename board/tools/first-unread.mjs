// board/tools/first-unread.mjs (to-do #2726): the chat never scrolls past unread messages. Starts a THROWAWAY bridge (its
// own port and temp state dir; never 8787 or 8788), seeds a read conversation, and walks the board in headless Chrome:
// he leaves at the end, messages arrive, he comes back (from the background, another tab, a reload); a message or a pile
// lands while he watches; the phone's keyboard opens; pictures land late. Each check says what was on screen, how many
// unread the button says, and what the bridge was told he has read (the app icon's badge counts from that).
//   node board/tools/first-unread.mjs [port=24641] [out dir=first-unread-shots] [--check] [--only=<part of a name>] [--wide | --size=1376x1032]
//   --bridge=<another checkout's tests/helpers/run-bridge.mjs>: walk that build instead (does it fail there?)
//   node board/tools/first-unread.mjs [port] --serve   (the seeded bridge alone, to walk by hand)
import {spawn} from "node:child_process";
import fs from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {launch} from "./shots.mjs";
import {pngOf} from "./seed.mjs";

const args = process.argv.slice(2).filter(a => !a.startsWith("--"));
const only = (process.argv.find(a => a.startsWith("--only=")) || "").slice(7);
const port = +(args[0] || 24641), out = path.resolve(args[1] || "first-unread-shots");
if (port === 8787 || port === 8788) { console.error("first-unread.mjs never runs on a live bridge's port"); process.exit(1); }
const RUN = (process.argv.find(a => a.startsWith("--bridge=")) || "").slice(9) || fileURLToPath(new URL("../../tests/helpers/run-bridge.mjs", import.meta.url));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const dir = fs.mkdtempSync(path.join(tmpdir(), "nr-unread-")), jobs = path.join(dir, "jobs");
let child = null;
process.on("exit", () => { try { if (child && child.exitCode === null) child.kill("SIGKILL"); } catch {} try { fs.rmSync(dir, {recursive: true, force: true}); } catch {} });
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => process.exit(1));

const startBridge = () => new Promise((ok, bad) => {
  child = spawn(process.execPath, [RUN, "--no-claude", "--web", "none", "--port", String(port), "--jobs-dir", jobs], {env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9"}, stdio: ["ignore", "pipe", "pipe"]});
  let text = ""; const t = setTimeout(() => bad(new Error("bridge did not start: " + text.slice(-400))), 15000);
  const on = d => { text += d; if (/jobs:/.test(text)) { clearTimeout(t); ok(); } };
  child.stdout.on("data", on); child.stderr.on("data", on);
});
const cli = (...a) => new Promise((ok, bad) => { const c = spawn(process.execPath, [RUN, ...a, "--port", String(port)], {cwd: tmpdir(), stdio: ["ignore", "ignore", "pipe"]}); let e = ""; c.stderr.on("data", d => { e += d; }); c.on("exit", code => code === 0 ? ok() : bad(new Error(a[0] + ": " + e))); });

const WORDS = "The build is signed and the store record is ready; nothing else is blocked, and the next step starts once it lands. ";
let n = 0;
const text = (kind, i) => `Note ${i}: ` + (kind === "long" ? Array.from({length: 26}, (_, k) => `Paragraph ${k + 1}. ${WORDS}`).join("\n\n") : WORDS.slice(0, 30 + (i * 37) % (WORDS.length - 30)));
// messages from Claude, in order: kinds "short", "long" (taller than any screen), "pic"; answers the numbers they got
async function say(kinds, {together = false} = {}) {
  const ids = [];
  const one = async kind => {
    const i = ++n; ids.push(i);
    const a = ["--say", text(kind, i), "--app", "chat"];
    if (kind === "pic") { const f = path.join(dir, `p${i}.png`); fs.writeFileSync(f, pngOf(600 + i, 400)); a.push("--image", f); }
    await cli(...a);
  };
  if (together) await Promise.all(kinds.map(one)); else for (const k of kinds) await one(k);
  return ids;
}
const shorts = k => Array(k).fill("short");
// what the bridge was told: how many of the notes are still unread by its mark
const unreadOnBridge = () => {
  const find = d => fs.readdirSync(d, {withFileTypes: true}).flatMap(e => e.isDirectory() ? find(path.join(d, e.name)) : [path.join(d, e.name)]);
  const files = find(dir), j = f => { const p = files.find(x => path.basename(x) === f); try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return {}; } };
  const mark = (j("chat-read.json").apps || {}).chat || 0;
  return (j("inbox.json").notes || []).filter(x => !x.routine && x.t > mark).length;
};

async function main() {
  await startBridge();
  await say(shorts(24));
  if (process.argv.includes("--serve")) {
    console.log(`board: http://127.0.0.1:${port}/board/#/chat  (a new note: node ${RUN} --say "..." --app chat --port ${port})`);
    await new Promise(() => {});
  }
  fs.mkdirSync(out, {recursive: true});
  const b = await launch(), ev = s => b.evalJs(s), url = `http://127.0.0.1:${port}/board/#/chat`;
  let holdPictures = 0;
  (async () => { // pictures as late as a scenario asks
    for (let seen = 0; !b.closed; await sleep(20)) for (; seen < b.events.length; seen++) {
      const e = b.events[seen];
      if (e.method === "Fetch.requestPaused") (async () => { await sleep(holdPictures); try { await b.send("Fetch.continueRequest", {requestId: e.params.requestId}); } catch {} })();
    }
  })();
  const LOG = `document.querySelector('[data-testid="ai.chat.log"]')`;
  const chatTab = async (name = "chat") => { for (let i = 0; i < 100; i++) { if (await ev(`(() => { const t = document.querySelector('[data-testid="board.tab.${name}"]'); if (!t) return false; if (!t.classList.contains("sel")) t.click(); return true; })()`).catch(() => false)) return; await sleep(50); } };
  const open = async () => { await b.send("Page.navigate", {url}); await chatTab(); for (let i = 0; i < 100 && !(await ev(`!!${LOG} && ${LOG}.querySelectorAll(".bubble").length > 0`).catch(() => false)); i++) await sleep(50); };
  const close = async () => { await b.send("Page.navigate", {url: "about:blank"}); await sleep(200); };
  const vis = state => ev(`(() => { window.__vis = ${JSON.stringify(state)}; if (!window.__visHooked) { window.__visHooked = true; Object.defineProperty(document, "visibilityState", {configurable: true, get: () => window.__vis}); Object.defineProperty(document, "hidden", {configurable: true, get: () => window.__vis === "hidden"}); } document.dispatchEvent(new Event("visibilitychange")); return true; })()`);
  // what is on screen: each note's top and foot from the log's top, the log's height, the line, the button, the end's gap
  const look = () => ev(`(() => { const l = ${LOG}, r = l.getBoundingClientRect(), notes = {};
    for (const x of l.querySelectorAll(".bubble")) { const m = /Note (\\d+):/.exec(x.textContent || ""); if (m) { const q = x.getBoundingClientRect(); notes[m[1]] = [Math.round(q.top - r.top), Math.round(q.bottom - r.top)]; } }
    const line = l.querySelector("#unread-line"), pill = document.querySelector('[data-testid="ai.chat.new"]');
    return {notes, h: Math.round(r.height), gap: Math.round(l.scrollHeight - l.scrollTop - l.clientHeight), line: line ? line.textContent.trim() : null, lineTop: line ? Math.round(line.getBoundingClientRect().top - r.top) : null, pill: pill ? pill.textContent.trim() : null}; })()`);
  const shot = async name => { const s = await b.send("Page.captureScreenshot", {format: "png"}); fs.writeFileSync(path.join(out, name + ".png"), Buffer.from(s.data, "base64")); };
  // his finger drags the log by dy (down the page: positive), a few px a frame as a real one
  const drag = async dy => {
    const at = await ev(`(() => { const r = ${LOG}.getBoundingClientRect(); return {x: Math.round(r.left + r.width - 12), y: Math.round(r.top + r.height / 2)}; })()`);
    await b.send("Input.dispatchTouchEvent", {type: "touchStart", touchPoints: [at]});
    const steps = Math.max(4, Math.ceil(Math.abs(dy) / 60));
    for (let i = 0; i < steps; i++) { await ev(`(${LOG}.scrollTop += ${dy / steps}, true)`); await sleep(20); }
    await b.send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []});
    await sleep(500);
  };
  const pressNewest = () => ev(`(() => { const p = document.querySelector('[data-testid="ai.chat.new"], [data-testid="ai.chat.back"]'); if (p) p.click(); return !!p; })()`);
  // everything read, the chat at its end
  const caughtUp = async () => { await close(); await open(); await sleep(2500); await pressNewest(); await drag(6000); await sleep(1500); await close(); await open(); await sleep(2000); };
  const fails = [];
  const ok = (name, what, yes, saw) => { console.log(`${yes ? "ok  " : "FAIL"} ${name}: ${what}${yes ? "" : "  saw " + JSON.stringify(saw)}`); if (!yes) fails.push(name + ": " + what); };
  const near = (v, lo, hi) => v !== null && v !== undefined && v >= lo && v <= hi;
  const landed = (name, v, first, count) => {
    const top = v.notes[first];
    ok(name, "the first unread message is near the top", top && near(top[0], 0, 110), {top, gap: v.gap});
    ok(name, `the line says New and ${count}, just above it`, v.line !== null && /New/.test(v.line) && v.line.includes(String(count)) && top && v.lineTop < top[0] && v.lineTop > -1, {line: v.line, at: v.lineTop});
  };
  const scenarios = {
    async "back from the background"(name) {
      await caughtUp(); await vis("hidden");
      const ids = await say(shorts(12)); await vis("visible"); await sleep(4500);
      const v = await look(); await shot("background");
      landed(name, v, ids[0], 12);
      ok(name, "those below are still unread on the bridge", near(unreadOnBridge(), 1, 11), unreadOnBridge());
      ok(name, "the button says how many are below", v.pill !== null && v.pill.includes(String(unreadOnBridge())), {pill: v.pill, unread: unreadOnBridge()});
      await drag(6000); await sleep(1800);
      ok(name, "read to the end: none left", unreadOnBridge() === 0 && (await look()).pill === null, {left: unreadOnBridge()});
      const at = (await look()).notes[ids[11]][0];
      await vis("hidden"); await sleep(600); await vis("visible"); await sleep(2500);
      const w = await look();
      ok(name, "seen and left: the line is gone and nothing moved", w.line === null && Math.abs(w.notes[ids[11]][0] - at) <= 3, {line: w.line, at, now: w.notes[ids[11]]});
    },
    async "back from another tab"(name) {
      await caughtUp(); await chatTab("todos");
      const ids = await say(shorts(12)); await sleep(3500); await chatTab("chat"); await sleep(1500);
      landed(name, await look(), ids[0], 12); await shot("tab");
    },
    async "a reload"(name) {
      await caughtUp(); await close();
      const ids = await say(shorts(12)); await open(); await sleep(4000);
      landed(name, await look(), ids[0], 12); await shot("reload");
      ok(name, "those below are still unread on the bridge", near(unreadOnBridge(), 1, 11), unreadOnBridge());
      const left = unreadOnBridge(); await close(); await open(); await sleep(3500); // away in the middle of the pile, and back
      const v = await look(), next = v.notes[ids[12 - left]];
      ok(name, "opened again in the middle of the pile: at the next unread, the line says how many", (near(next[0], 0, 110) || v.gap <= 2) && next[0] >= 0 && v.line.includes(String(left)), {next, left, line: v.line, gap: v.gap});
    },
    async "the keyboard opens"(name) {
      await caughtUp(); await close();
      const ids = await say(shorts(12)); await open(); await sleep(3500);
      await ev(`(document.querySelector('[data-testid="ai.chat.composer"]').focus(), true)`);
      await b.send("Emulation.setDeviceMetricsOverride", {width: size[0], height: Math.round(size[1] * 0.57), deviceScaleFactor: 2, mobile: true}); await sleep(1500);
      const v = await look(); await shot("keyboard");
      ok(name, "the first unread message is still on screen", v.notes[ids[0]] && near(v.notes[ids[0]][0], -4, v.h) && v.notes[ids[0]][1] <= v.h, v.notes[ids[0]]);
      await b.send("Emulation.setDeviceMetricsOverride", {width: size[0], height: size[1], deviceScaleFactor: 2, mobile: true}); await sleep(600);
    },
    async "watching the end"(name) {
      await caughtUp();
      const [one] = await say(shorts(1)); await sleep(4500);
      let v = await look();
      ok(name, "one that fits is followed, with no line", v.gap <= 2 && v.notes[one][1] <= v.h && v.line === null, {gap: v.gap, line: v.line});
      ok(name, "and is read", unreadOnBridge() === 0, unreadOnBridge());
      const [long] = await say(["long"]); await sleep(4500);
      v = await look(); await shot("long");
      ok(name, "one taller than the screen shows from its start", near(v.notes[long][0], 0, 110), v.notes[long]);
      ok(name, "and is not read yet", unreadOnBridge() === 1, unreadOnBridge());
      const later = await say(shorts(1)); await sleep(4000);
      const w = await look();
      ok(name, "another one after it moves nothing", w.notes[later[0]] && Math.abs(w.notes[long][0] - v.notes[long][0]) <= 3, w.notes[long]);
      await pressNewest(); await sleep(1800); v = await look();
      ok(name, "the button jumps to the newest and marks them read", v.gap <= 2 && v.pill === null && unreadOnBridge() === 0, {gap: v.gap, left: unreadOnBridge()});
    },
    async "scrolled up"(name) {
      await caughtUp(); await drag(-900);
      const before = await look(), keep = Object.entries(before.notes).find(([, t]) => t[0] >= 0)[0];
      await say(shorts(2)); await sleep(4500);
      const v = await look();
      ok(name, "nothing moves", Math.abs(v.notes[keep][0] - before.notes[keep][0]) <= 1, {was: before.notes[keep], now: v.notes[keep]});
      ok(name, "the button says 2", v.pill !== null && v.pill.includes("2"), v.pill);
      ok(name, "both are unread on the bridge", unreadOnBridge() === 2, unreadOnBridge());
    },
    async "late pictures"(name) {
      await caughtUp(); await close();
      const ids = await say(["short", "pic", "pic", "short", "pic", "short"]); holdPictures = 5000;
      await open(); await sleep(2500);
      const v = await look(), tops = [];
      for (let i = 0; i < 30; i++) { tops.push((await look()).notes[ids[0]][0]); await sleep(250); }
      holdPictures = 0; await shot("pictures");
      landed(name, v, ids[0], 6);
      ok(name, "its place holds while the pictures land", Math.max(...tops) - Math.min(...tops) <= 3, [Math.min(...tops), Math.max(...tops)]);
    },
    async "sixty"(name) {
      await caughtUp(); await close();
      const ids = await say(shorts(60)); await open(); await sleep(4000);
      landed(name, await look(), ids[0], 60);
      await drag(700); await sleep(1500);
      const v = await look(), seen = ids.filter(i => v.notes[i][1] <= v.h).length;
      ok(name, "exactly the ones that were on screen are read", Math.abs(60 - seen - unreadOnBridge()) <= 1, {seen, left: unreadOnBridge()});
    },
    async "read on another device"(name) {
      await caughtUp(); const old = await ev(`Object.keys(localStorage).filter(k => k.includes("seenNoteT")).map(k => [k, localStorage.getItem(k)])`);
      await say(shorts(12)); await sleep(3500); await pressNewest(); await sleep(1800); await close(); // read here = read on the bridge
      await b.send("Page.navigate", {url: `http://127.0.0.1:${port}/board/icon.png`}); await sleep(300);
      await ev(`(${JSON.stringify(old)}.forEach(([k, v]) => localStorage.setItem(k, v)), true)`); // this device's own mark is the old one
      await open(); await sleep(3500);
      const v = await look();
      ok(name, "nothing is new here", v.line === null && v.pill === null && v.gap <= 2, {line: v.line, pill: v.pill, gap: v.gap});
    },
    async "his own message"(name) {
      await caughtUp(); await close(); await say(shorts(12)); await open(); await sleep(3500);
      await ev(`(document.querySelector('[data-testid="ai.chat.composer"]').focus(), true)`);
      await b.send("Input.insertText", {text: "On my way."});
      await ev(`(document.querySelector('[data-testid="ai.chat.send"]').click(), true)`); await sleep(3500);
      const v = await look(); await shot("sent");
      ok(name, "goes to the end", v.gap <= 2, v.gap);
      ok(name, "and what was there is read", unreadOnBridge() === 0, unreadOnBridge());
    },
    async "a reaction"(name) { // to-do #3415: a long message above held the mark although he answered a later one
      await caughtUp(); const ids = await say(["long", "short", "short"]); await sleep(4500);
      ok(name, "a long message and two after it are unread at first", unreadOnBridge() === 3, unreadOnBridge());
      await ev(`(() => { const x = [...document.querySelectorAll(".bubble")].find(b => b.textContent.includes("Note ${ids[2]}:")); x.querySelector('[data-testid*="react"], [aria-label*="eact"]').click(); return true; })()`); await sleep(600);
      await ev(`([...document.querySelectorAll('[data-testid*=".react."]')][0].click(), true)`); await sleep(2500);
      const v = await look();
      ok(name, "all three are read", unreadOnBridge() === 0 && v.pill === null, {left: unreadOnBridge(), pill: v.pill});
    },
    async "the page hidden"(name) { // read only once he is back
      await caughtUp(); await vis("hidden"); await say(shorts(2)); await sleep(3500);
      ok(name, "nothing that came meanwhile is read", unreadOnBridge() === 2, unreadOnBridge());
      await vis("visible"); await sleep(4000);
      ok(name, "back at the end, both are", unreadOnBridge() === 0, unreadOnBridge());
    },
  };
  const own = /^--size=(\d+)x(\d+)$/.exec(process.argv.find(a => a.startsWith("--size=")) || "");
  const size = own ? [+own[1], +own[2]] : process.argv.includes("--wide") ? [1024, 1366] : [390, 844];
  try {
    await b.send("Fetch.enable", {patterns: [{urlPattern: "*/v1/images/*", requestStage: "Response"}, {urlPattern: "*/v1/shots/*", requestStage: "Response"}]});
    await b.send("Emulation.setDeviceMetricsOverride", {width: size[0], height: size[1], deviceScaleFactor: 2, mobile: true});
    await b.send("Emulation.setTouchEmulationEnabled", {enabled: true, maxTouchPoints: 5});
    for (const [name, f] of Object.entries(scenarios)) if (name.includes(only)) try { await f(name); } catch (e) { ok(name, "ran", false, String(e).slice(0, 300)); }
  } finally { b.closed = true; await b.close(); }
  console.log(fails.length ? `${fails.length} FAILED` : "all ok");
  process.exit(fails.length && process.argv.includes("--check") ? 1 : 0);
}
await main();
