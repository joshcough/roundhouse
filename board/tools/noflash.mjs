// board/tools/noflash.mjs (#132, #141): proof that the board never reloads by itself, never loses his text, and
// reconnects by itself after a bridge restart. Starts a THROWAWAY bridge (its own port and temp state dir; never 8787
// or 8788), opens the board in one headless browser, types into the composer, picks a reply, scrolls the chat up, then:
//   1. a deploy: the thread poll's "build" is rewritten to another stamp (the DevTools Fetch domain; no file touched):
//      no reload, his text and place kept, the bar offers Reload
//   2. a bridge restart (#141: the key is kept in the state dir): while it is down only a dim "Reconnecting…" chip;
//      then no reload, NO bar, his text, reply and scroll kept, and a note posted after the restart shows up live
//   3. a restart with --rotate-board-key (the key really changed): no reload, his text kept, the bar offers Reload
//   4. his tap on Reload: the text, the reply and the tab come back
// Pictures go to <out dir>. Exit 1 on any failure.
//   node board/tools/noflash.mjs [port=24577] [out dir=noflash-shots]
import {spawn, spawnSync} from "node:child_process";
import fs from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {launch} from "./shots.mjs";
import {seed} from "./seed.mjs";

const port = +(process.argv[2] || 24577);
const out = process.argv[3] || "noflash-shots";
if (port === 8787 || port === 8788) { console.error("noflash.mjs never runs on a live bridge's port"); process.exit(1); }
const RUN = fileURLToPath(new URL("../../tests/helpers/run-bridge.mjs", import.meta.url));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const dir = fs.mkdtempSync(path.join(tmpdir(), "nr-noflash-"));
const OTHER = "fedcba9876543210";
let child = null;

function startBridge(extra = []) {
  return new Promise((ok, bad) => {
    const c = spawn(process.execPath, [RUN, "--no-claude", "--web", "none", "--port", String(port), "--jobs-dir", path.join(dir, "jobs"), ...extra], {env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9"}, stdio: ["ignore", "pipe", "pipe"]});
    let text = ""; const t = setTimeout(() => bad(new Error("bridge did not start: " + text.slice(-400))), 15000);
    const on = d => { text += d; if (/jobs:/.test(text)) { clearTimeout(t); ok(c); } };
    c.stdout.on("data", on); c.stderr.on("data", on);
    c.on("exit", code => { clearTimeout(t); if (!/jobs:/.test(text)) bad(new Error("bridge exited " + code + ": " + text.slice(-400))); });
  });
}
async function stopBridge() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const gone = new Promise(r => child.once("exit", r));
  child.kill(); await Promise.race([gone, sleep(4000)]);
  if (child.exitCode === null && child.signalCode === null) { child.kill("SIGKILL"); await gone; }
}
process.on("exit", () => { try { if (child && child.exitCode === null) child.kill("SIGKILL"); } catch {} try { fs.rmSync(dir, {recursive: true, force: true}); } catch {} });

const fails = [];
const check = (name, ok, got) => { console.log(`${ok ? "ok" : "FAILED"}  ${name}${got === undefined ? "" : "  (" + JSON.stringify(got) + ")"}`); if (!ok) fails.push(name); };

const STATE = `(() => {
  const c = document.querySelector('[data-testid="ai.chat.composer"]');
  const log = document.querySelector('[data-testid="ai.chat.log"]');
  // to-do #309: the reload line is a notice in the header (its id in the line's data-ids, whichever notice is first)
  const ids = ((document.querySelector('[data-testid="board.notices"]') || {dataset: {}}).dataset.ids || "").split(" ");
  const bar = ids.includes("bridge-restarted") ? {textContent: "The bridge restarted"} : ids.includes("new-build") ? {textContent: "A new version is available"} : null;
  const about = document.querySelector('[data-testid="ai.chat.about"]');
  const conn = document.querySelector('[data-testid="board.conn"]');
  return { marker: window.__noflash === 1, composer: c ? c.value : null, focused: document.activeElement === c,
    about: about ? about.textContent : null, bar: bar ? bar.textContent : null,
    conn: conn ? conn.textContent : null, connCls: conn ? conn.className : null,
    fromBottom: log ? Math.round(log.scrollHeight - log.scrollTop - log.clientHeight) : null,
    scrollTop: log ? Math.round(log.scrollTop) : null,
    live: log ? log.textContent.includes("Posted after the restart") : null,
    bg: getComputedStyle(document.documentElement).backgroundColor, hash: location.hash };
})()`;

async function main() {
  child = await startBridge();
  seed(port);
  for (let i = 1; i <= 30; i++) spawnSync(process.execPath, [RUN, "--say", `Note ${i}: a line long enough to take some room in the chat lane, so the log scrolls.`, "--app", "chat", "--port", String(port)], {cwd: tmpdir()});
  fs.mkdirSync(out, {recursive: true});
  const b = await launch();
  const shot = async name => { const s = await b.send("Page.captureScreenshot", {format: "png"}); const f = path.join(out, name + ".png"); fs.writeFileSync(f, Buffer.from(s.data, "base64")); console.log("picture " + path.resolve(f)); };
  const loads = () => b.events.filter(e => e.method === "Page.loadEventFired").length;
  let deployed = false, rewritten = 0, pumping = true;
  // the "deploy": every thread answer says another build while `deployed`
  const pump = (async () => {
    let seen = 0;
    while (pumping) {
      for (; seen < b.events.length; seen++) {
        const e = b.events[seen];
        if (e.method !== "Fetch.requestPaused") continue;
        const p = e.params;
        try {
          if (!deployed || p.responseStatusCode !== 200) { await b.send("Fetch.continueRequest", {requestId: p.requestId}); continue; }
          const body = await b.send("Fetch.getResponseBody", {requestId: p.requestId});
          const j = JSON.parse(body.base64Encoded ? Buffer.from(body.body, "base64").toString("utf8") : body.body);
          j.build = OTHER; rewritten++;
          await b.send("Fetch.fulfillRequest", {requestId: p.requestId, responseCode: 200, responseHeaders: p.responseHeaders, body: Buffer.from(JSON.stringify(j)).toString("base64")});
        } catch { try { await b.send("Fetch.continueRequest", {requestId: p.requestId}); } catch {} }
      }
      await sleep(25);
    }
  })();
  try {
    await b.send("Emulation.setDeviceMetricsOverride", {width: 1366, height: 800, deviceScaleFactor: 1, mobile: false});
    await b.send("Fetch.enable", {patterns: [{urlPattern: "*/v1/board/thread*", requestStage: "Response"}]});
    const url = `http://127.0.0.1:${port}/board/#/chat`;
    await b.send("Page.navigate", {url});
    await sleep(800);
    await b.evalJs(`localStorage.clear(); localStorage.setItem("board.chat", "1"); sessionStorage.clear()`);
    await b.send("Page.reload", {ignoreCache: true});
    await sleep(3500);
    // his work in progress: a reply to the last note, half a message, the chat scrolled up
    await b.evalJs(`(() => { const r = [...document.querySelectorAll('[data-testid="ai.chat.log"] .reply-btn')]; r[r.length - 1].click(); })()`);
    await sleep(300);
    await b.evalJs(`document.querySelector('[data-testid="ai.chat.composer"]').focus()`);
    await b.send("Input.insertText", {text: "half a reply I am still writing"});
    await b.evalJs(`(() => { const l = document.querySelector('[data-testid="ai.chat.log"]'); l.scrollTop = Math.max(0, l.scrollHeight - l.clientHeight - 300); l.dispatchEvent(new Event("scroll")); })()`);
    await b.evalJs(`window.__noflash = 1`);
    await sleep(500);
    const before = await b.evalJs(STATE);
    const loads0 = loads();
    console.log("before: " + JSON.stringify(before));
    check("the page's background is dark", /rgb\((\d+), (\d+), (\d+)\)/.test(before.bg) && before.bg.match(/\d+/g).slice(0, 3).every(n => +n < 60), before.bg);
    check("his text is in the composer", before.composer === "half a reply I am still writing", before.composer);
    check("the reply chip is up", before.about !== null, before.about);
    await shot("1-before");

    // 1. a deploy
    deployed = true;
    await sleep(10000); // three or more thread polls (3 s each)
    const afterDeploy = await b.evalJs(STATE);
    console.log("after deploy: " + JSON.stringify(afterDeploy) + "  thread answers rewritten: " + rewritten);
    check("deploy: the thread said another build", rewritten > 0, rewritten);
    check("deploy: no reload (marker kept, no new load)", afterDeploy.marker && loads() === loads0, {marker: afterDeploy.marker, loads: loads() - loads0});
    check("deploy: his text is kept", afterDeploy.composer === before.composer, afterDeploy.composer);
    check("deploy: the composer keeps focus", afterDeploy.focused, afterDeploy.focused);
    check("deploy: the reply chip is kept", afterDeploy.about === before.about, afterDeploy.about);
    check("deploy: the chat did not move", Math.abs(afterDeploy.fromBottom - before.fromBottom) <= 2, [before.fromBottom, afterDeploy.fromBottom]);
    check("deploy: the bar offers Reload", (afterDeploy.bar || "").startsWith("A new version is available"), afterDeploy.bar);
    await shot("2-after-deploy");

    // 2. a bridge restart (#141): the key is kept, so the board just reconnects
    deployed = false;
    await sleep(4000); // the thread answers its real build again: the deploy bar goes (checked below)
    const preRestart = await b.evalJs(STATE);
    await stopBridge();
    let sawChip = null;
    for (let i = 0; i < 20 && !sawChip; i++) { await sleep(250); const st = await b.evalJs(STATE); if (st.conn === "Reconnecting…") sawChip = st; }
    check("restart: while it is down, only the dim 'Reconnecting…' chip", !!sawChip && /reconnecting/.test(sawChip.connCls) && sawChip.bar === null, sawChip && {conn: sawChip.conn, cls: sawChip.connCls, bar: sawChip.bar});
    if (sawChip) await shot("3a-reconnecting");
    child = await startBridge();
    spawnSync(process.execPath, [RUN, "--say", "Posted after the restart: this must show up live.", "--app", "chat", "--port", String(port)], {cwd: tmpdir()});
    let afterRestart = null;
    for (let i = 0; i < 80; i++) { await sleep(250); afterRestart = await b.evalJs(STATE); if (afterRestart.live && afterRestart.conn !== "Reconnecting…") break; }
    await sleep(1500); // a round or two more: nothing may move after it settled
    afterRestart = await b.evalJs(STATE);
    console.log("after restart: " + JSON.stringify(afterRestart));
    check("restart: no reload (marker kept, no new load)", afterRestart.marker && loads() === loads0, {marker: afterRestart.marker, loads: loads() - loads0});
    check("restart: no bar (the key was kept)", afterRestart.bar === null, afterRestart.bar);
    check("restart: reconnected (no chip, no red)", afterRestart.conn !== "Reconnecting…" && !/\bbad\b/.test(afterRestart.connCls), {conn: afterRestart.conn, cls: afterRestart.connCls});
    check("restart: a note posted after the restart shows up live", afterRestart.live, afterRestart.live);
    check("restart: his text is kept", afterRestart.composer === before.composer, afterRestart.composer);
    check("restart: the composer keeps focus", afterRestart.focused, afterRestart.focused);
    check("restart: the reply chip is kept", afterRestart.about === before.about, afterRestart.about);
    check("restart: the chat did not move (scroll kept)", Math.abs(afterRestart.scrollTop - preRestart.scrollTop) <= 2, [preRestart.scrollTop, afterRestart.scrollTop]);
    await shot("3-after-restart");

    // 3. a restart that rotates the key: the bar, still no reload
    await stopBridge();
    await sleep(1500);
    child = await startBridge(["--rotate-board-key"]);
    let afterRotate = null;
    for (let i = 0; i < 80; i++) { await sleep(250); afterRotate = await b.evalJs(STATE); if (afterRotate.bar) break; }
    console.log("after a rotated key: " + JSON.stringify(afterRotate));
    check("rotate: no reload (marker kept, no new load)", afterRotate.marker && loads() === loads0, {marker: afterRotate.marker, loads: loads() - loads0});
    check("rotate: his text is kept", afterRotate.composer === before.composer, afterRotate.composer);
    check("rotate: the reply chip is kept", afterRotate.about === before.about, afterRotate.about);
    check("rotate: the bar says so and offers Reload", (afterRotate.bar || "").startsWith("The bridge restarted"), afterRotate.bar);
    await shot("3b-after-rotate");

    // 4. his tap on Reload: everything of his comes back
    await b.evalJs(`document.querySelector('[data-testid="board.notices.action"]').click()`);
    await sleep(5000);
    const afterReload = await b.evalJs(STATE);
    console.log("after his Reload: " + JSON.stringify(afterReload));
    check("his Reload did reload (marker gone)", !afterReload.marker, afterReload.marker);
    check("his Reload: his text came back", afterReload.composer === before.composer, afterReload.composer);
    check("his Reload: the reply chip came back", afterReload.about === before.about, afterReload.about);
    check("his Reload: the tab came back", afterReload.hash === before.hash, afterReload.hash);
    check("his Reload: the chat is back near where he was", afterReload.fromBottom !== null && Math.abs(afterReload.fromBottom - afterRotate.fromBottom) <= 40, [afterRotate.fromBottom, afterReload.fromBottom]);
    check("his Reload: the bar is gone (reconnected)", afterReload.bar === null, afterReload.bar);
    await shot("4-after-his-reload");
  } finally {
    pumping = false; await pump.catch(() => {});
    await b.close();
    await stopBridge();
  }
  console.log(fails.length ? `${fails.length} FAILED` : "all ok");
  process.exit(fails.length ? 1 : 0);
}
main().catch(async e => { console.error(e); await stopBridge(); process.exit(1); });
