// board/tools/battery.mjs (to-do #3954): what the board costs a phone while nobody touches it. Starts a THROWAWAY bridge
// (its own port and temp state dir; never 8787 or 8788) with a full, made-up board: 400 messages (40 pictures), 300
// to-dos, 100 workers (two running), 110 changes, 200 stories. Opens it in headless Chromium at 390x844, the processor
// slowed down 4 times, and counts for one window per screen: main-thread time by kind, paints, layouts, timers that
// fired, DOM changes, requests and bytes. "idle": nothing happens on the bridge. "busy": the two workers report every
// 3 s. "hidden": the page is not on the screen (the phone locked, another app in front).
//   node board/tools/battery.mjs [port=24741] [--secs=60] [--screens=chat,work,...] [--modes=idle,busy,hidden] [--slow=4] [--json=<file>] [--why] [--shot=<dir>]
//   node board/tools/battery.mjs [port] --serve   (the full bridge alone, to walk by hand)
//   --profile: also a CPU profile of each window, the time by function (its own, and with what it calls)
// Screens: chat, work, workopen (a worker's row opened: its steps, the ring on the running one), todos, plan, settings,
// typing (Chat with the typing dots, on a bridge of its own: his message stays unanswered).
// BATTERY_BROWSER=<path> names the browser; else Playwright's headless shell. On a Mac never an app from /Applications:
// that one shows itself in the Dock.
// --slow: how many times slower the processor is made (1: this Mac as it is).
// Times are main-thread milliseconds per minute on the slowed-down processor; 600 ms a minute is 1 % of that core.
import {spawn} from "node:child_process";
import fs from "node:fs";
import {homedir, tmpdir} from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {launch} from "./shots.mjs";
import {pngOf} from "./seed.mjs";
import {dayKey} from "../../bridge/decisions.mjs";

const RUN = fileURLToPath(new URL("../../tests/helpers/run-bridge.mjs", import.meta.url));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const WORDS = "The build is signed and the record waits on you; nothing else is blocked, and the next step starts once it lands. ".repeat(12);
const words = i => WORDS.slice((i * 13) % 90, (i * 13) % 90 + 40 + (i * 137) % 900);

// ---- the made-up board, written as the bridge keeps it
export function writeState(dir, {typing = false} = {}, now = Date.now()) {
  const st = path.join(dir, "jobs", "state"), min = 60000;
  fs.mkdirSync(path.join(st, "images"), {recursive: true});
  const put = (f, o) => fs.writeFileSync(path.join(st, f), JSON.stringify(o));
  const png = pngOf(1000, 660), pic = i => { const id = "img_mbattery" + String(i).padStart(10, "0"); fs.writeFileSync(path.join(st, "images", id + ".png"), png); return {id, w: 1000, h: 660}; };
  const notes = [], msgs = [];
  for (let i = 1; i <= 200; i++) {
    const t = now - (201 - i) * 4 * min;
    msgs.push({id: i, t: t - 2 * min, receivedAt: t - 2 * min, app: "chat", acked: true, device: "iphone", origin: "app", text: "Question " + i + ": " + words(i).slice(0, 160), delivered: true, deliveredAt: t - 2 * min, done: true, answered: true, readAt: t - 2 * min});
    notes.push({id: i, t, app: "chat", from: "terminal", text: `Note ${i}: ${words(i)}\n\n- one **thing** in #${i}\n- \`another\` thing`, replyTo: i, ...(i % 5 ? {} : {images: [pic(i)]})});
  }
  if (typing) msgs.push({id: 201, t: now - 1000, receivedAt: now - 1000, app: "chat", acked: true, device: "iphone", origin: "app", text: "Question 201: is it done?", delivered: true, deliveredAt: now - 1000, readAt: now - 1000}); // read, not answered: the dots
  put("inbox.json", {last: 200, notes});
  put("terminal.json", {last: msgs.length, msgs});
  put("chat-read.json", {apps: {chat: {t: now, at: now}}});
  const agents = [];
  for (let i = 1; i <= 100; i++) {
    const run = i > 98, t = now - (101 - i) * 20 * min;
    agents.push({id: "w" + i, label: "Job " + i + ": " + words(i).slice(0, 50), model: "opus", state: run ? "running" : "done", startedAt: t, brief: words(i), messages: [], touched: true, handLabel: true, rev: i, status: "running the specs", statusAt: now, lastAt: now,
      steps: ["Look", "Build", "Test", "Report"].map((text, n) => ({text, ...(!run || n === 0 ? {at: t + n * min} : {})})), ...(run ? {} : {endedAt: t + 15 * min, finishedAt: t + 15 * min, result: words(i + 3)})});
  }
  put("agents.json", {last: 100, agents, young: 0, spawns: 1, made: 1, archived: 0});
  const todos = [];
  for (let i = 1; i <= 300; i++) todos.push({id: i, title: "To-do " + i + ": " + words(i).slice(0, 60), kind: i % 9 ? "for-claude" : "for-you", created: now - i * 30 * min, done: i > 180, rev: i, detail: words(i), why: words(i).slice(0, 120), priority: i % 5 ? "normal" : "high", steps: ["Look", "Build"], ...(i > 180 ? {doneAt: now - i * min, doneBy: "claude"} : {})});
  // today's "Yesterday: 60 decisions" note is out already: from midnight to 5 these rows ended yesterday, and the note, unread, kept a timer going
  put("todos.json", {last: 300, next: 301, decisionsSince: 0, digestDay: dayKey(now), todos});
  const changes = [];
  for (let i = 1; i <= 110; i++) changes.push({id: "acme/app#" + i, title: "Change " + i + ": " + words(i).slice(0, 50), state: i > 97 ? "open" : "merged", ref: "#" + i, repo: "acme/app", url: "https://github.com/acme/app/pull/" + i, pipeline: i % 4 ? "success" : "running", created: now - i * 60 * min, updated: now - i * 50 * min, rev: i, ...(i > 97 ? {} : {endedAt: now - i * 40 * min})});
  put("changes.json", {last: 110, changes, swept: now, checkedAt: now, hidden: {}});
  const stories = [];
  for (let i = 1; i <= 200; i++) stories.push({ref: "acme/app#" + (1000 + i), title: "Story " + i, url: "https://github.com/acme/app/issues/" + (1000 + i), open: i <= 130, trusted: true, rank: i, createdAt: now - i * 90 * min, why: words(i), criteria: [{id: "a1", text: words(i + 1).slice(0, 80), done: false, dropped: false}, {id: "a2", text: "It works", done: i > 130, dropped: false}], notes: "", other: "", flags: [], format: "ok", blockedBy: [], blocks: [], prs: [], ...(i > 130 ? {closedAt: now - i * min, reason: "completed"} : {})});
  put("stories.json", {last: 1, repos: [{repo: "acme/app", at: now}], stories, errors: [], order: {}, checkedAt: now});
}

async function startBridge(port, dir) {
  const c = spawn(process.execPath, [RUN, "--no-claude", "--web", "none", "--port", String(port), "--jobs-dir", path.join(dir, "jobs")], {env: {...process.env, CLAUDE_CONFIG_DIR: path.join(dir, "claude"), BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9"}, stdio: ["ignore", "pipe", "pipe"]});
  await new Promise((ok, bad) => {
    let text = ""; const t = setTimeout(() => bad(new Error("bridge did not start: " + text.slice(-400))), 30000);
    const on = d => { text += d; if (/jobs:/.test(text)) { clearTimeout(t); ok(); } };
    c.stdout.on("data", on); c.stderr.on("data", on);
    c.on("exit", code => { clearTimeout(t); bad(new Error("bridge exited " + code + ": " + text.slice(-600))); });
  });
  return c;
}

export function browser() {
  if (process.env.BATTERY_BROWSER) return [process.env.BATTERY_BROWSER];
  const base = path.join(homedir(), "Library/Caches/ms-playwright");
  let own = []; try { own = fs.readdirSync(base).filter(d => d.startsWith("chromium_headless_shell-")).sort().reverse().map(d => path.join(base, d, "chrome-headless-shell-mac-arm64", "chrome-headless-shell")); } catch { /* none */ }
  return [...own, "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"];
}

// counts in the page: timers that fired, frames asked for, DOM changes by element; and the page made hidden on demand
const COUNTERS = `(() => {
  const C = window.__cost = {timers: 0, frames: 0, dom: 0, changed: {}};
  const wrap = (name, key) => { const f = window[name]; window[name] = (fn, ...a) => f.call(window, typeof fn === "function" ? (...x) => { C[key]++; return fn(...x); } : fn, ...a); };
  wrap("setTimeout", "timers"); wrap("setInterval", "timers"); wrap("requestAnimationFrame", "frames");
  new MutationObserver(l => { C.dom += l.length; for (const m of l) { const e = m.target.nodeType === 1 ? m.target : m.target.parentElement; const k = e ? e.tagName.toLowerCase() + "." + String(e.getAttribute("class") || "").split(" ").slice(0, 2).join(".") + ":" + (m.attributeName || m.type) : "?"; C.changed[k] = (C.changed[k] || 0) + 1; } }).observe(document, {subtree: true, childList: true, characterData: true, attributes: true});
  let hid = false;
  Object.defineProperty(Document.prototype, "visibilityState", {configurable: true, get: () => hid ? "hidden" : "visible"});
  Object.defineProperty(Document.prototype, "hidden", {configurable: true, get: () => hid});
  window.__hide = on => { hid = on; document.dispatchEvent(new Event("visibilitychange")); };
})()`;

const HASH = {chat: "#/chat", typing: "#/chat", work: "#/agents", workopen: "#/agents", todos: "#/todos", plan: "#/plan", settings: "#/settings"};
export async function openScreen(b, port, screen, {slow = 4, settle = 12000} = {}) {
  await b.send("Emulation.setDeviceMetricsOverride", {width: 390, height: 844, deviceScaleFactor: 3, mobile: true});
  await b.send("Emulation.setTouchEmulationEnabled", {enabled: true});
  await b.send("Emulation.setCPUThrottlingRate", {rate: 1});
  await b.send("Page.navigate", {url: "about:blank"}); await sleep(200);
  await b.send("Page.navigate", {url: `http://127.0.0.1:${port}/board/${HASH[screen]}`});
  await sleep(settle);
  if (screen === "workopen") await b.evalJs(`document.querySelector(".slim-btn").click()`);
  await b.send("Emulation.setCPUThrottlingRate", {rate: slow});
  await sleep(1500);
}
export async function prepare(b) {
  await b.send("Network.enable"); await b.send("Performance.enable");
  await b.send("Page.addScriptToEvaluateOnNewDocument", {source: COUNTERS});
}

// one window, everything per minute
export async function measure(b, secs) {
  const metrics = async () => Object.fromEntries((await b.send("Performance.getMetrics")).metrics.map(m => [m.name, m.value]));
  await b.evalJs(`Object.assign(window.__cost, {timers: 0, frames: 0, dom: 0, changed: {}}); window.boardDraws = {}`);
  b.events.length = 0;
  await b.send("Tracing.start", {transferMode: "ReportEvents", traceConfig: {includedCategories: ["devtools.timeline"], excludedCategories: ["*"]}});
  const m0 = await metrics(), t0 = Date.now();
  await sleep(secs * 1000);
  const m1 = await metrics(), per = 60000 / (Date.now() - t0);
  const net = b.events.filter(e => e.method.startsWith("Network."));
  await b.send("Tracing.end");
  for (let i = 0; i < 100 && !b.events.some(e => e.method === "Tracing.tracingComplete"); i++) await sleep(100);
  const traced = b.events.filter(e => e.method === "Tracing.dataCollected").flatMap(e => e.params.value);
  const c = JSON.parse(await b.evalJs("JSON.stringify(window.__cost)")), draws = JSON.parse(await b.evalJs("JSON.stringify(window.boardDraws || {})")); // Utils.Same.counted
  const ms = k => Math.round((m1[k] - m0[k]) * 1000 * per), count = x => Math.round(x * per);
  const paint = traced.filter(e => ["Paint", "PrePaint", "Layerize", "Commit", "UpdateLayer"].includes(e.name)).reduce((s, e) => s + (e.tdur || e.dur || 0), 0) / 1000;
  const paths = {}; for (const e of net) if (e.method === "Network.requestWillBeSent") { const p = new URL(e.params.request.url).pathname; paths[p] = (paths[p] || 0) + 1; }
  return {task: ms("TaskDuration"), script: ms("ScriptDuration"), style: ms("RecalcStyleDuration"), layout: ms("LayoutDuration"), paint: Math.round(paint * per),
    paints: count(traced.filter(e => e.name === "Paint").length), layouts: count(m1.LayoutCount - m0.LayoutCount), styles: count(m1.RecalcStyleCount - m0.RecalcStyleCount), timers: count(c.timers), frames: count(c.frames), dom: count(c.dom),
    requests: count(Object.values(paths).reduce((a, x) => a + x, 0)), kb: Math.round(net.filter(e => e.method === "Network.loadingFinished").reduce((s, e) => s + e.params.encodedDataLength, 0) / 1024 * per),
    animations: await b.evalJs(`document.getAnimations().filter(a => a.playState === "running").length`), draws: count(draws.board || 0), drawn: draws, paths, changed: c.changed};
}

// Where the time went: [function, own ms, ms with what it calls], the largest first.
export function byFunction(profile) {
  const node = new Map(profile.nodes.map(n => [n.id, n])), up = new Map(), own = new Map(), all = new Map();
  for (const n of profile.nodes) for (const c of n.children || []) up.set(c, n.id);
  const name = n => `${n.callFrame.functionName || "(anonymous)"} ${path.basename(n.callFrame.url || "")}:${n.callFrame.lineNumber + 1}`;
  profile.samples.forEach((id, i) => {
    const us = profile.timeDeltas[i], seen = new Set();
    own.set(name(node.get(id)), (own.get(name(node.get(id))) || 0) + us);
    for (let x = id; x !== undefined; x = up.get(x)) { const k = name(node.get(x)); if (!seen.has(k)) { seen.add(k); all.set(k, (all.get(k) || 0) + us); } }
  });
  return [...all].map(([k, us]) => [k, Math.round((own.get(k) || 0) / 1000), Math.round(us / 1000)]).sort((a, b) => b[2] - a[2]);
}

// fn({dir, port, post, report}) with the full bridge up; report(n): both running workers say something new
export async function withBoard(port, fn, opts = {}) {
  if (port === 8787 || port === 8788) throw new Error("battery.mjs never runs on a live bridge's port");
  const dir = fs.mkdtempSync(path.join(tmpdir(), "nr-battery-"));
  let bridge = null;
  const kill = () => { try { if (bridge) bridge.kill("SIGKILL"); } catch { /* gone */ } fs.rmSync(dir, {recursive: true, force: true}); };
  process.once("exit", kill);
  try {
    writeState(dir, opts);
    bridge = await startBridge(port, dir);
    const post = (to, body) => fetch(`http://127.0.0.1:${port}/v1/${to}`, {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify(body)}).then(async r => { if (!r.ok) throw new Error(`the bridge refused ${to}: ${r.status} ${await r.text()}`); return r.json(); });
    return await fn({dir, port, post, report: n => Promise.all(["w99", "w100"].map(id => post("agents", {id, event: "status", text: "running spec " + n})))});
  } finally {
    if (bridge && bridge.exitCode === null) { const gone = new Promise(r => bridge.once("exit", r)); bridge.kill(); await Promise.race([gone, sleep(3000)]); }
    kill(); process.removeListener("exit", kill);
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const flag = (k, d) => (process.argv.find(a => a.startsWith("--" + k + "=")) || "--" + k + "=" + d).split("=").slice(1).join("=");
  const port = +(process.argv.slice(2).find(a => /^\d+$/.test(a)) || 24741), secs = +flag("secs", 60);
  const screens = flag("screens", "chat,work,workopen,todos,plan,settings,typing").split(","), all = [];
  for (const typing of [false, true]) if (screens.some(x => (x === "typing") === typing)) await withBoard(port, async w => {
    if (process.argv.includes("--serve") && !typing) { console.log(`board: http://127.0.0.1:${port}/board/ (Ctrl-C stops it)`); await new Promise(r => process.once("SIGINT", r)); return; }
    const b = await launch(browser()), out = [];
    try {
      await prepare(b);
      for (const screen of screens.filter(x => (x === "typing") === typing)) for (const mode of flag("modes", "idle,busy,hidden").split(",")) {
        await openScreen(b, port, screen, {slow: +flag("slow", 4)});
        if (mode === "hidden") { await b.evalJs("__hide(true)"); await sleep(4000); }
        let n = 0, bad = null; const t = mode === "busy" ? setInterval(() => { w.report(++n).catch(e => { bad = e; }); }, 3000) : null;
        if (t) await sleep(3500);
        const prof = process.argv.includes("--profile");
        if (prof) { await b.send("Profiler.enable"); await b.send("Profiler.start"); }
        const r = await measure(b, secs); clearInterval(t);
        if (prof) {
          const p = byFunction((await b.send("Profiler.stop")).profile);
          console.log(`with what it calls:\n${p.slice(0, 45).map(x => `  ${x[2]} ms (own ${x[1]})  ${x[0]}`).join("\n")}\nby itself:\n${[...p].sort((a, c) => c[1] - a[1]).slice(0, 25).map(x => `  ${x[1]} ms  ${x[0]}`).join("\n")}`);
        }
        if (bad) throw bad;
        out.push({screen, mode, ...r});
        const {paths, changed, drawn, ...line} = r;
        console.log(`${screen} ${mode}: ${(r.task / 600).toFixed(1)} % of a core  ${JSON.stringify(line)}`);
        if (process.argv.includes("--why")) console.log("   ", JSON.stringify(drawn), JSON.stringify(paths), JSON.stringify(Object.entries(changed).sort((a, c) => c[1] - a[1]).slice(0, 12)));
        if (flag("shot", "")) fs.writeFileSync(path.join(flag("shot", ""), `${screen}-${mode}.png`), Buffer.from((await b.send("Page.captureScreenshot", {format: "png"})).data, "base64"));
      }
    } finally { await b.close(); }
    all.push(...out);
    if (flag("json", "")) fs.writeFileSync(flag("json", ""), JSON.stringify(all, null, 1));
  }, {typing});
}
