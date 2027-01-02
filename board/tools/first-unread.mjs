// board/tools/first-unread.mjs (to-do #2726): the chat never scrolls past unread messages. Starts a THROWAWAY bridge (its
// own port and temp state dir; never 8787 or 8788), seeds a read conversation, and walks the board in headless Chrome:
// he leaves at the end, messages arrive, he comes back (from the background, another tab, a reload); a message or a pile
// lands while he watches; the phone's keyboard opens; pictures land late. Each check says what was on screen, how many
// unread the button says, and what the bridge was told he has read (the app icon's badge counts from that).
//   node board/tools/first-unread.mjs [port=24641] [out dir=first-unread-shots] [--check] [--only=<part of a name>] [--wide | --size=1376x1032]
//   --bridge=<another checkout's tests/helpers/run-bridge.mjs>: walk that build instead (does it fail there?)
//   --only=reply: only an answer to an earlier message (to-do #4293): nothing moves, a line says it is sent, the quote is a way there and back
//   --only=tap: only the button (to-do #3816): "12 new messages" brings the first unread one to the top, "Go to the end" the end
//   --text=extraLarge (his size), --split (Work beside Chat), --relay (paired through relay-dev.mjs's relay; port+1 is the page)
//   node board/tools/first-unread.mjs [port] --serve   (the seeded bridge alone, to walk by hand)
import {spawn} from "node:child_process";
import fs from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {launch, pairRelay} from "./shots.mjs";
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

const RELAY = process.argv.includes("--relay"), RELAY_DEV = fileURLToPath(new URL("./relay-dev.mjs", import.meta.url));
const startRelay = () => new Promise((ok, bad) => { // the Mac on `port`, the page on `port`+1, its state inside `dir`
  child = spawn(process.execPath, [RELAY_DEV, String(port)], {env: {...process.env, TMPDIR: dir}, stdio: ["ignore", "pipe", "pipe"]});
  let text = ""; const t = setTimeout(() => bad(new Error("the relay did not start: " + text.slice(-400))), 40000);
  const on = d => { text += d; if (/^page:/m.test(text)) { clearTimeout(t); setTimeout(ok, 1500); } };
  child.stdout.on("data", on); child.stderr.on("data", on);
});
const startBridge = () => new Promise((ok, bad) => {
  child = spawn(process.execPath, [RUN, "--no-claude", "--web", "none", "--port", String(port), "--jobs-dir", jobs], {env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9"}, stdio: ["ignore", "pipe", "pipe"]});
  let text = ""; const t = setTimeout(() => bad(new Error("bridge did not start: " + text.slice(-400))), 15000);
  const on = d => { text += d; if (/jobs:/.test(text)) { clearTimeout(t); ok(); } };
  child.stdout.on("data", on); child.stderr.on("data", on);
});
const cli = (...a) => new Promise((ok, bad) => { const c = spawn(process.execPath, [RUN, ...a, "--port", String(port)], {cwd: tmpdir(), stdio: ["ignore", "ignore", "pipe"]}); let e = ""; c.stderr.on("data", d => { e += d; }); c.on("exit", code => code === 0 ? ok() : bad(new Error(a[0] + ": " + e))); });

const WORDS = "The build is signed and the store record is ready; nothing else is blocked, and the next step starts once it lands. ";
let n = 0;
const text = (kind, i) => `Note ${i}: ` + (kind === "some" ? Array.from({length: 6}, (_, k) => `Part ${k + 1}. ${WORDS}`).join("\n\n") : kind === "long" ? Array.from({length: 26}, (_, k) => `Paragraph ${k + 1}. ${WORDS}`).join("\n\n") : WORDS.slice(0, 30 + (i * 37) % (WORDS.length - 30)));
// messages from Claude, in order: kinds "short", "some" (a few fill a screen), "long" (taller than any screen), "pic"; answers the numbers they got
async function say(kinds, {together = false} = {}) {
  const ids = [];
  const one = async kind => {
    const i = ++n; ids.push(i);
    const a = ["--say", text(kind, i), "--app", "chat"];
    if (kind === "pic" || kind === "tall") { const f = path.join(dir, `p${i}.png`); fs.writeFileSync(f, kind === "tall" ? pngOf(600 + i, 1500) : pngOf(600 + i, 400)); a.push("--image", f); }
    await cli(...a);
  };
  if (together) await Promise.all(kinds.map(one)); else for (const k of kinds) await one(k);
  return ids;
}
const shorts = k => Array(k).fill("short");
// what the bridge was told: the notes still unread by its mark (their numbers), and how many
const unreadNotes = () => {
  const find = d => fs.readdirSync(d, {withFileTypes: true}).flatMap(e => e.isDirectory() ? find(path.join(d, e.name)) : [path.join(d, e.name)]);
  const files = find(dir), j = f => { const p = files.find(x => path.basename(x) === f && !x.includes("page-jobs")); try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return {}; } };
  const mark = (j("chat-read.json").apps || {}).chat || 0;
  const old = files.filter(x => /\/archive\/inbox-[\d-]+\.jsonl$/.test(x) && !x.includes("page-jobs")).flatMap(x => fs.readFileSync(x, "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l))); // the live file keeps the last 200
  return [...old, ...(j("inbox.json").notes || [])].filter(x => !x.routine && x.t > mark).sort((a, b) => a.t - b.t).map(x => +(/^Note (\d+):/.exec(x.text) || [])[1] || 0);
};
const unreadOnBridge = () => unreadNotes().length;

async function main() {
  if (RELAY) process.env.TMPDIR = dir; // relay-dev.mjs and pairRelay meet over a file in the temp folder
  await (RELAY ? startRelay() : startBridge());
  await say(shorts(24));
  if (process.argv.includes("--serve")) {
    console.log(`board: http://127.0.0.1:${port}/board/#/chat  (a new note: node ${RUN} --say "..." --app chat --port ${port})`);
    await new Promise(() => {});
  }
  fs.mkdirSync(out, {recursive: true});
  const b = await launch(), ev = s => b.evalJs(s);
  let url = `http://127.0.0.1:${port}/board/#/chat`;
  let holdPictures = 0, sends = "go"; // sends: "go", "refuse" (the bridge says no) or "lost" (no road)
  (async () => { // pictures as late as a scenario asks
    for (let seen = 0; !b.closed; await sleep(20)) for (; seen < b.events.length; seen++) {
      const e = b.events[seen];
      if (e.method === "Fetch.requestPaused") (async () => {
        if (/\/v1\/terminal$/.test(new URL(e.params.request.url).pathname)) {
          const how = e.params.request.method === "POST" ? sends : "go", requestId = e.params.requestId;
          try { await (how === "lost" ? b.send("Fetch.failRequest", {requestId, errorReason: "ConnectionFailed"}) : how === "refuse" ? b.send("Fetch.fulfillRequest", {requestId, responseCode: 400, responseHeaders: [{name: "Content-Type", value: "application/json"}], body: Buffer.from(JSON.stringify({error: "that message cannot be answered"})).toString("base64")}) : b.send("Fetch.continueRequest", {requestId})); } catch {}
          return;
        }
        await sleep(holdPictures); try { await b.send("Fetch.continueRequest", {requestId: e.params.requestId}); } catch {} })();
    }
  })();
  const LOG = `document.querySelector('[data-testid="ai.chat.log"]')`;
  const chatTab = async (name = "chat") => { for (let i = 0; i < 100; i++) { if (await ev(`(() => { const t = document.querySelector('[data-testid="board.tab.${name}"]'); if (!t) return false; if (!t.classList.contains("sel")) t.click(); return true; })()`).catch(() => false)) return; await sleep(50); } };
  const open = async () => { await b.send("Page.navigate", {url}); await chatTab(); for (let i = 0; i < 100 && !(await ev(`!!${LOG} && ${LOG}.querySelectorAll(".bubble").length > 0`).catch(() => false)); i++) await sleep(50); };
  const close = async () => { await b.send("Page.navigate", {url: "about:blank"}); await sleep(200); };
  const vis = state => ev(`(() => { window.__vis = ${JSON.stringify(state)}; if (!window.__visHooked) { window.__visHooked = true; Object.defineProperty(document, "visibilityState", {configurable: true, get: () => window.__vis}); Object.defineProperty(document, "hidden", {configurable: true, get: () => window.__vis === "hidden"}); } document.dispatchEvent(new Event("visibilitychange")); return true; })()`);
  // what is on screen: each note's top and foot from the log's top, the log's height, the line, the button, the end's gap
  const look = () => ev(`(() => { const l = ${LOG}, r = l.getBoundingClientRect(), notes = {};
    for (const x of l.querySelectorAll(".bubble.theirs")) { const m = /Note (\\d+):/.exec(x.textContent || ""); if (m) { const q = x.getBoundingClientRect(); notes[m[1]] = [Math.round(q.top - r.top), Math.round(q.bottom - r.top)]; } }
    const line = l.querySelector("#unread-line"), pill = document.querySelector(".new-pill");
    return {notes, y: Math.round(r.top), h: Math.round(r.height), gap: Math.round(l.scrollHeight - l.scrollTop - l.clientHeight), line: line ? line.textContent.trim() : null, lineTop: line ? Math.round(line.getBoundingClientRect().top - r.top) : null, pill: pill ? pill.textContent.trim() : null}; })()`);
  const drawn = async i => { for (let k = 0; k < 100; k++) { if ((await look()).notes[i]) { await sleep(600); return; } await sleep(200); } }; // Note i has come (the relay is slower)
  // his finger on the button, where it is on screen
  const tapPill = async () => {
    const at = await ev(`(() => { const p = document.querySelector(".new-pill"); if (!p) return null; const r = p.getBoundingClientRect(); return {x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2)}; })()`);
    if (!at) return false;
    await b.send("Input.dispatchTouchEvent", {type: "touchStart", touchPoints: [at]}); await sleep(60);
    await b.send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []}); return true;
  };
  const shot = async name => { const s = await b.send("Page.captureScreenshot", {format: "png"}); fs.writeFileSync(path.join(out, name + ".png"), Buffer.from(s.data, "base64")); };
  // his finger drags the log by dy (down the page: positive), a few px a frame as a real one
  const drag = async (dy, most = 1000) => {
    const at = await ev(`(() => { const r = ${LOG}.getBoundingClientRect(); return {x: Math.round(r.left + r.width - 12), y: Math.round(r.top + r.height / 2)}; })()`);
    await b.send("Input.dispatchTouchEvent", {type: "touchStart", touchPoints: [at]});
    const steps = Math.min(most, Math.max(4, Math.ceil(Math.abs(dy) / 60)));
    for (let i = 0; i < steps; i++) { await ev(`(${LOG}.scrollTop += ${dy / steps}, true)`); await sleep(20); }
    await b.send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []});
    await sleep(500);
  };
  // the button that says "new messages": the first unread one to the top, its line over it, and it holds there; then
  // "Go to the end" does that and nothing passed on the way counts as read
  const tapFirst = async (name, {hold = 1500, count = 0, back = false} = {}) => { // back: from the end, where he saw the last ones
    let v = await look(); const left = unreadNotes(), first = left[0], pill0 = v.pill;
    ok(name, `the button says how many are new${count ? ` (${count})` : ""}`, /new message/i.test(v.pill || "") && (!count || v.pill.includes(String(count))), {pill: v.pill, left: left.length, first: v.notes[first]});
    await shot(name.replace(/\W+/g, "-") + "-before");
    await tapPill(); await sleep(900); v = await look(); await shot(name.replace(/\W+/g, "-"));
    const top = v.notes[first];
    ok(name, `a tap brings the first unread message (Note ${first}) to the top`, top && near(top[0], 0, 130), {top, gap: v.gap, h: v.h});
    const said = +(/^\d+/.exec(pill0 || "") || [1])[0], lineN = +(/\d+/.exec(v.line || "") || [0])[0];
    ok(name, "the line says the number the button said", said === lineN, {button: pill0, line: v.line});
    ok(name, "the New line is over it", v.line !== null && top && v.lineTop > -1 && v.lineTop < top[0] && top[0] - v.lineTop < 100, {line: v.line, at: v.lineTop, top});
    const tops = []; for (let t = 0; t < hold; t += 250) { await sleep(250); tops.push(((await look()).notes[first] || [NaN])[0]); }
    ok(name, "and it stays there", top && tops.every(t => Math.abs(t - top[0]) <= 3), {was: top, tops});
    v = await look();
    const below = left.filter(i => v.notes[i] && v.notes[i][0] > v.h).length;
    ok(name, "those below the screen are still unread", back || unreadOnBridge() >= below, {below, left: unreadOnBridge()});
    return {first, below, left};
  };
  const tapEnd = async (name, {below}) => {
    let v = await look();
    ok(name, 'then the button says "Go to the end"', /^Go to the end/.test(v.pill || ""), {pill: v.pill, gap: v.gap});
    const before = unreadOnBridge(); await tapPill(); await sleep(2200); v = await look(); await shot(name.replace(/\W+/g, "-") + "-end");
    ok(name, "a second tap goes to the end", v.gap <= 2, v.gap);
    const onScreen = Object.values(v.notes).filter(t => t[1] > 0).length;
    ok(name, "what it passed is still unread", below <= onScreen || unreadOnBridge() >= before - 1, {before, below, onScreen, left: unreadOnBridge()});
    return v;
  };
  const pressNewest = () => ev(`(() => { const p = document.querySelector(".new-pill, .back-pill"); if (p) p.click(); return !!p; })()`);
  // everything read, the chat at its end
  const caughtUp = async () => {
    await close(); await open(); await sleep(2500);
    for (let i = 0; i < 4 && (i === 0 || unreadOnBridge() > 0); i++) { await pressNewest(); await sleep(700); if (unreadOnBridge() > 0 && (await look()).gap <= 2) { await pressNewest(); await sleep(700); } await drag((await look()).gap + 400, 40); await sleep(1500); }
    await close(); await open(); await sleep(2000);
  };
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
      ok(name, "he is at the first one: the button goes to the end", /^Go to the end/.test(v.pill || ""), {pill: v.pill, unread: unreadOnBridge()});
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
      await pressNewest(); await sleep(1800); await drag((await look()).gap + 100); await sleep(1500); v = await look();
      ok(name, "read down to the newest: none left", v.gap <= 2 && v.pill === null && unreadOnBridge() === 0, {gap: v.gap, left: unreadOnBridge()});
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
      await say(shorts(12)); await sleep(3500); await drag(9000); await sleep(1800); await close(); // read here = read on the bridge
      await b.send("Page.navigate", {url: new URL(url).origin + "/board/icon.png"}); await sleep(300);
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
  // to-do #3816: he comes back and taps the button
  Object.assign(scenarios, {
    async "tap: asleep in the middle"(name) {
      await caughtUp(); await drag(-1500); await sleep(500); await vis("hidden"); await say(shorts(14)); await vis("visible"); await sleep(4500);
      await tapEnd(name, await tapFirst(name, {count: 14}));
      const v = await look();
      ok(name, "at the end the button leads back up to the ones he skipped", /new message/i.test(v.pill || "") && /↑/.test(v.pill), v.pill);
      ok(name, "and it covers nothing of the newest message", await ev(`(() => { const p = document.querySelector(".new-pill").getBoundingClientRect(), bs = [...${LOG}.querySelectorAll(".bubble")], q = bs[bs.length - 1].getBoundingClientRect(); return p.bottom < q.top; })()`), null);
      await vis("hidden"); await sleep(700); await vis("visible"); await sleep(4000);
      ok(name, "away and back with nothing newer: he is still at the end", (await look()).gap <= 2, (await look()).gap);
      await tapFirst(name + ", again", {back: true});
      ok(name, "and the way to the end is still there", /^Go to the end/.test(await ev(`(document.querySelector(".new-pill, .back-pill") || {}).textContent || ""`)), null);
    },
    async "tap: asleep at the end"(name) { // it wakes at the first unread one: the button must say what is left to do
      await caughtUp(); await vis("hidden"); const ids = await say(shorts(14)); await vis("visible"); await sleep(4500);
      const v = await look(); landed(name, v, ids[0], 14);
      await tapEnd(name, {below: ids.filter(i => v.notes[i][0] > v.h).length});
    },
    async "tap: opened fresh, left in the middle"(name) {
      await caughtUp(); await drag(-1500); await sleep(1200); await close(); await say(shorts(14)); await open(); await sleep(4500);
      const v = await look();
      if (/new message/i.test(v.pill || "")) await tapFirst(name); else landed(name, v, n - 13, 14);
      await drag(-1600); await sleep(800); await tapEnd(name, await tapFirst(name + ", scrolled up"));
    },
    async "tap: after another tab"(name) {
      await caughtUp(); await drag(-1500); await sleep(800); await chatTab("todos"); await say(shorts(14)); await sleep(3500); await chatTab("chat"); await sleep(1500);
      await tapEnd(name, await tapFirst(name, {count: 14}));
    },
    async "tap: sixty"(name) {
      await caughtUp(); await drag(-1500); await sleep(500); await vis("hidden"); await say(shorts(60)); await vis("visible"); await sleep(5000);
      await tapEnd(name, await tapFirst(name, {count: 60}));
    },
    async "tap: more than a page"(name) { // 200 rows a page: the first unread one is not in the newest answer
      await caughtUp(); await drag(-1500); await sleep(500); await vis("hidden"); await say(shorts(230)); await vis("visible"); await sleep(6000);
      await tapEnd(name, await tapFirst(name, {count: 230}));
    },
    async "tap: the link lost meanwhile"(name) { // never hidden: the polls just stopped, and more than a page came
      await caughtUp(); await drag(-1500); await sleep(500);
      await b.send("Network.enable"); await b.send("Network.emulateNetworkConditions", {offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1});
      await say(shorts(230));
      await b.send("Network.emulateNetworkConditions", {offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1}); await sleep(16000);
      await tapFirst(name, {count: 230});
    },
    async "tap: late tall pictures"(name) {
      await caughtUp(); await drag(-1500); await sleep(500); await vis("hidden"); holdPictures = 3500;
      await say(["pic", "short", "tall", "tall", "short", "tall", ...shorts(8)]); await vis("visible"); await sleep(3000);
      const r = await tapFirst(name, {hold: 6000}); await tapEnd(name, r); holdPictures = 0;
    },
    async "tap: pictures above it"(name) { // read ones above, not loaded, come while he reads the first unread one
      await caughtUp(); await say(["tall", "tall", "tall"]); await caughtUp(); await drag(-1500); await sleep(600); await close(); await say(shorts(14)); holdPictures = 3500;
      await open(); await sleep(1500); await drag(-900); await sleep(300); await tapFirst(name, {hold: 6000}); holdPictures = 0;
    },
    async "tap: part of them read"(name) { // the line stands over the first of the pile; he has read on since
      await caughtUp(); await vis("hidden"); const ids = await say(shorts(40)); await vis("visible"); await sleep(4500);
      await drag(900); await sleep(1600); await drag(-1700); await sleep(1300);
      const left = unreadOnBridge();
      ok(name, "some are read, some not", left > 3 && left < 40, {left, ids: ids.length});
      await tapEnd(name, await tapFirst(name, {count: left}));
    },
    async "tap: part read on another device"(name) {
      await caughtUp(); await drag(-1500); await sleep(800);
      const old = await ev(`Object.keys(localStorage).filter(k => k.includes("seenNoteT")).map(k => [k, localStorage.getItem(k)])`);
      await vis("hidden"); await say(shorts(40)); await vis("visible"); await sleep(4500); await pressNewest(); await sleep(900); await drag(1500); await sleep(1600); const left = unreadOnBridge(); await close();
      await b.send("Page.navigate", {url: new URL(url).origin + "/board/icon.png"}); await sleep(300);
      await ev(`(${JSON.stringify(old)}.forEach(([k, v]) => localStorage.setItem(k, v)), true)`);
      await open(); await sleep(4000);
      ok(name, "some were read there", left > 3 && left < 40 && unreadOnBridge() <= left, {left, now: unreadOnBridge()});
      await drag(-1700); await sleep(800); await tapEnd(name, await tapFirst(name));
    },
    async "tap: more come while he looks"(name) {
      await caughtUp(); await drag(-1500); await sleep(500); await vis("hidden"); await say(shorts(14)); await vis("visible"); await sleep(4500);
      const r = await tapFirst(name), at = (await look()).notes[r.first][0];
      await drawn((await say(shorts(3)))[2]);
      const v = await look();
      ok(name, "nothing moves", Math.abs(v.notes[r.first][0] - at) <= 3, {at, now: v.notes[r.first]});
      ok(name, "the line counts them", (v.line || "").includes("17"), v.line);
      await tapEnd(name, r);
    },
    async "tap: some land as he goes to the end"(name) {
      await caughtUp(); await drag(-1500); await sleep(500); await vis("hidden"); const ids = await say(shorts(14)), woke = Date.now(); await vis("visible"); await drawn(ids[13]); console.log(`     drawn ${Date.now() - woke} ms after he came back`); await sleep(1000);
      await tapFirst(name); const coming = say(shorts(2)); await tapPill(); await drawn((await coming)[1]); await sleep(1500);
      const v = await look();
      ok(name, "he is at the end, with them on screen", v.gap <= 2, {gap: v.gap, pill: v.pill, line: v.line});
      ok(name, "the ones he passed are still unread", unreadOnBridge() > 2, unreadOnBridge());
    },
    async "tap: they all fit"(name) { // two short ones just under what he sees: one tap, and that is all
      await caughtUp(); await drag(-1500); await sleep(500); await drawn((await say(shorts(2)))[1]); await tapPill(); await sleep(2500);
      const v = await look();
      ok(name, "both on screen, read, no button", v.gap <= 2 && v.pill === null && unreadOnBridge() === 0, {gap: v.gap, pill: v.pill, left: unreadOnBridge()});
    },
  });
  // to-do #4293: he answers the first of several unread messages and reads on
  const tapOn = async sel => {
    const at = await ev(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(sel)})].pop(); if (!e) return null; const r = e.getBoundingClientRect(); return {x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2)}; })()`);
    if (!at) return false;
    await b.send("Input.dispatchTouchEvent", {type: "touchStart", touchPoints: [at]}); await sleep(50);
    await b.send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []}); await sleep(150); return true;
  };
  const keyboard = async up => { await b.send("Emulation.setDeviceMetricsOverride", {width: size[0], height: Math.round(size[1] * (up ? 0.57 : 1)), deviceScaleFactor: 2, mobile: true}); await sleep(400); };
  const idOf = i => ev(`(() => { const x = [...${LOG}.querySelectorAll(".bubble.theirs")].find(b => b.textContent.includes("Note ${i}:")); return x ? x.dataset.testid : null; })()`);
  const LINE = ".reply-sent", lineNow = () => ev(`(() => { const e = document.querySelector(${JSON.stringify(LINE)}); return e ? e.textContent.trim() : null; })()`);
  const mineAt = words => ev(`(() => { const l = ${LOG}.getBoundingClientRect(), x = [...${LOG}.querySelectorAll(".bubble.mine")].find(b => b.textContent.includes(${JSON.stringify(words)})); if (!x) return null; const r = x.getBoundingClientRect(); return {id: x.dataset.testid, top: Math.round(r.top - l.top), foot: Math.round(r.bottom - l.top), h: Math.round(l.height), marked: x.classList.contains("landed")}; })()`);
  const answer = async (i, words) => { // with the phone's keyboard up while he types, and gone once it is sent
    await tapOn(`[data-testid="${await idOf(i)}.reply"]`); await keyboard(true);
    await ev(`(document.querySelector('[data-testid="ai.chat.composer"]').focus(), true)`);
    await b.send("Input.insertText", {text: words}); await sleep(300);
    const before = await look();
    await tapOn('[data-testid="ai.chat.send"]'); await ev(`(document.activeElement.blur(), true)`); await keyboard(false);
    return before;
  };
  // where a note is on the page (the header above the log is smaller while he types): what his eyes see
  const yOf = (v, i) => v.y + v.notes[i][0];
  const five = async () => { await caughtUp(); await close(); const ids = await say(Array(5).fill("some")); await open(); await sleep(3500); return ids; };
  Object.assign(scenarios, {
    async "reply: to the first of five"(name) {
      const ids = await five(), left = unreadOnBridge();
      ok(name, "most of them are unread", left >= 2, left);
      const was = await answer(ids[0], "Yes, go ahead."), tops = [];
      for (let t = 0; t < 12; t++) { tops.push(yOf(await look(), ids[0])); await sleep(120); }
      ok(name, "nothing moves while it is sent and the keyboard closes", tops.every(t => Math.abs(t - yOf(was, ids[0])) <= 1), {was: yOf(was, ids[0]), tops});
      await shot("reply-sent");
      ok(name, "a line says that it is sent", /^Reply sent/.test(await lineNow() || ""), await lineNow());
      ok(name, "a screen reader hears it", await ev(`[...document.querySelectorAll('.composer [role="status"]')].some(e => /^Reply sent/.test(e.textContent))`), null);
      const v = await look(), fits = ids.filter(i => v.notes[i][1] <= v.h).length;
      ok(name, "those he has not seen are still unread", unreadOnBridge() >= 5 - fits - 1 && unreadOnBridge() >= 2, {left: unreadOnBridge(), fits});
      ok(name, "the New line and the button are still there", /* the bridge's own "#1 is saved" note may be counted too */ +(/\d+/.exec(v.line || "") || [0])[0] >= 5 && v.pill !== null, {was: [was.line, was.pill], now: [v.line, v.pill]});
      await drawn((await say(["some"]))[0]);
      ok(name, "a message that comes below moves nothing", Math.abs(yOf(await look(), ids[0]) - yOf(was, ids[0])) <= 1, (await look()).notes[ids[0]]);
      await sleep(9500);
      ok(name, "the line goes by itself", await lineNow() === null, await lineNow());
      ok(name, "and that moves nothing", Math.abs(yOf(await look(), ids[0]) - yOf(was, ids[0])) <= 1, (await look()).notes[ids[0]]);
      await drag(6000); await sleep(1800);
      ok(name, "read to the end: none left", unreadOnBridge() === 0 && (await look()).pill === null, {left: unreadOnBridge()});
    },
    async "reply: the line leads to it and back"(name) {
      const ids = await five(), was = await answer(ids[0], "The blue one, please."); await sleep(1200);
      const left = unreadOnBridge(), at = await look();
      await tapOn(LINE); await sleep(1500);
      const m = await mineAt("The blue one"); await shot("reply-shown");
      ok(name, "a tap shows his message, marked", m && m.top >= 0 && m.foot <= m.h && m.marked, m);
      ok(name, "what it passed is still unread", unreadOnBridge() >= left - 1 && unreadOnBridge() >= 2, {left, now: unreadOnBridge()});
      ok(name, "the button leads up to the first unread one", /↑/.test((await look()).pill || ""), (await look()).pill);
      await tapOn('[data-testid="ai.chat.place.back"]'); await sleep(1200);
      const v = await look();
      ok(name, "one tap and he is where he was", v.notes[ids[0]] && Math.abs(yOf(v, ids[0]) - yOf(at, ids[0])) <= 2, {typing: yOf(was, ids[0]), at: [at.y, at.notes[ids[0]]], now: [v.y, v.notes[ids[0]]]});
    },
    async "reply: the quote leads to the message and back"(name) {
      const ids = await five(); await answer(ids[0], "Sounds good to me."); await sleep(1500);
      await drag(9000); await sleep(2000);
      const was = await mineAt("Sounds good"), gap = (await look()).gap; await shot("quote-before");
      await tapOn(`[data-testid="${was.id}.quote"]`); await sleep(1500);
      const v = await look(), top = v.notes[ids[0]]; await shot("quote-shown");
      ok(name, "a tap on the quote shows the message it answers", top && top[0] >= -1 && top[0] < v.h - 60, top);
      ok(name, "marked", await ev(`[...document.querySelectorAll(".bubble.landed")].some(b => b.textContent.includes("Note ${ids[0]}:"))`), null);
      await tapOn('[data-testid="ai.chat.place.back"]'); await sleep(1200);
      const back = await mineAt("Sounds good"); await shot("quote-back");
      ok(name, "one tap and he is where he was", back && Math.abs(back.top - was.top) <= 2 && Math.abs((await look()).gap - gap) <= 2, {was, back});
      ok(name, "and the way back is gone", await ev(`!document.querySelector(".pics-back")`), null);
    },
    async "reply: the quote by keyboard"(name) { // the key he pressed on it is not him scrolling: the way back stays, and has the focus
      const ids = await five(); await answer(ids[0], "Fine by me."); await sleep(1500); await drag(9000); await sleep(2500);
      const was = await mineAt("Fine by me"), enter = async () => { for (const type of ["keyDown", "keyUp"]) await b.send("Input.dispatchKeyEvent", {type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, ...(type === "keyDown" ? {text: "\r"} : {})}); await sleep(1500); };
      const at = () => ev(`(document.activeElement && document.activeElement.dataset.testid) || ""`);
      await ev(`(document.querySelector('[data-testid="${was.id}.quote"]').focus({preventScroll: true, focusVisible: true}), true)`); await enter();
      ok(name, "there, with the focus on the way back", (await look()).notes[ids[0]][1] > 0 && await at() === "ai.chat.place.back", await at());
      await enter(); const back = await mineAt("Fine by me");
      ok(name, "and back, with the focus on the quote", Math.abs(back.top - was.top) <= 2 && await at() === was.id + ".quote", {was, back, at: await at()});
    },
    async "reply: it does not go"(name) {
      const ids = await five(); sends = "lost";
      const was = await answer(ids[0], "Ship the small one."); await sleep(1800);
      ok(name, "no road: the line says so, where he is", /^Reply not sent yet/.test(await lineNow() || "") && Math.abs(yOf(await look(), ids[0]) - yOf(was, ids[0])) <= 1, await lineNow());
      await shot("reply-waits"); sends = "go"; await sleep(5000);
      ok(name, "it goes by itself", /^Reply sent/.test(await lineNow() || ""), await lineNow());
      await sleep(9500); sends = "refuse";
      const w = await answer(ids[0], "And the big one."); await sleep(1500); const v = await look(); await shot("reply-refused");
      const box = await ev(`({said: (document.querySelector('[data-testid="ai.chat.notSent"]') || {}).textContent || "", draft: (() => { const c = document.querySelector('[data-testid="ai.chat.composer"]'); return c.value ?? c.textContent; })(), about: (document.querySelector('[data-testid="ai.chat.about"]') || {}).textContent || ""})`);
      ok(name, "refused: said over the box, his words and what they answer are back in it", /^Not sent/.test(box.said) && box.draft.includes("And the big one.") && box.about !== "", box);
      ok(name, "and nothing moved", Math.abs(yOf(v, ids[0]) - yOf(w, ids[0])) <= 1 && await lineNow() === null, {was: w.notes[ids[0]], now: v.notes[ids[0]]});
      sends = "go"; await tapOn('[data-testid="ai.chat.retry"]'); await sleep(2000);
    },
    async "reply: at the end"(name) {
      await caughtUp(); const id = (await say(["short"]))[0]; await drawn(id); await sleep(1500);
      await answer(id, "Thanks."); await sleep(2500);
      const v = await look(), m = await mineAt("Thanks.");
      ok(name, "follows the end as before, with no line", v.gap <= 2 && m && m.foot <= m.h && await lineNow() === null, {gap: v.gap, m, line: await lineNow()});
    },
  });
  const own = /^--size=(\d+)x(\d+)$/.exec(process.argv.find(a => a.startsWith("--size=")) || "");
  const size = own ? [+own[1], +own[2]] : process.argv.includes("--wide") ? [1024, 1366] : [390, 844];
  try {
    await b.send("Fetch.enable", {patterns: [{urlPattern: "*/v1/images/*", requestStage: "Response"}, {urlPattern: "*/v1/shots/*", requestStage: "Response"}, {urlPattern: "*/v1/terminal", requestStage: "Request"}]});
    await b.send("Emulation.setDeviceMetricsOverride", {width: size[0], height: size[1], deviceScaleFactor: 2, mobile: true});
    await b.send("Emulation.setTouchEmulationEnabled", {enabled: true, maxTouchPoints: 5});
    if (RELAY) url = (await pairRelay(b, port + 1, port, {width: size[0], height: size[1]})).replace(/#.*$/, "") + "#/chat";
    const pref = (/^--text=(\w+)$/m.exec(process.argv.find(a => a.startsWith("--text=")) || "") || [])[1], split = process.argv.includes("--split");
    if (pref || split) {
      if (!RELAY) { await b.send("Page.navigate", {url}); await sleep(1500); }
      const lanes = {v: 1, order: ["chat", "agents", "todos", "mrs"], hidden: ["todos", "mrs"], widths: {}, last: null};
      await ev(`(${pref ? `localStorage.setItem("board.textSize", ${JSON.stringify(pref)}),` : ""} ${split ? `localStorage.setItem("board.chat", "1"), localStorage.setItem("board.lanes", ${JSON.stringify(JSON.stringify(lanes))}),` : ""} true)`);
      await close();
    }
    for (const [name, f] of Object.entries(scenarios)) if (name.includes(only) && !(split && /another tab$/.test(name))) try { await f(name); } catch (e) { ok(name, "ran", false, String(e).slice(0, 300)); }
  } finally { b.closed = true; await b.close(); }
  console.log(fails.length ? `${fails.length} FAILED` : "all ok");
  process.exit(fails.length && process.argv.includes("--check") ? 1 : 0);
}
await main();
