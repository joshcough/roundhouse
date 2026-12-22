// board/tools/slow-note.mjs (to-do #2291): how long a new note takes to show on a slow link while pictures load, and
// how many pictures a second open fetches again. Starts a THROWAWAY bridge (its own port and temp state dir; never
// 8787 or 8788) from the repo this file is in, seeds 36 notes (five with pictures), and opens the board in headless
// Chrome as a 390 px phone. The bridge's answers come at slow-3G speed as in chat-steady.mjs (a 2 s round trip plus
// 50 KB/s, pictures 5 s later still). Each open: a new note is said once the chat is drawn, and the time until its
// bubble shows is measured; the picture requests are counted.
//   node board/tools/slow-note.mjs [port=24641] [--opens=2]
import {spawn, spawnSync} from "node:child_process";
import fs from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {launch} from "./shots.mjs";
import {pngOf} from "./seed.mjs";

const args = process.argv.slice(2).filter(a => !a.startsWith("--"));
const port = +(args[0] || 24641);
const opens = +((process.argv.find(a => a.startsWith("--opens=")) || "--opens=2").slice(8));
if (port === 8787 || port === 8788) { console.error("slow-note.mjs never runs on a live bridge's port"); process.exit(1); }
const RUN = fileURLToPath(new URL("../../tests/helpers/run-bridge.mjs", import.meta.url));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const dir = fs.mkdtempSync(path.join(tmpdir(), "nr-slow-"));
let child = null;
process.on("exit", () => { try { if (child && child.exitCode === null) child.kill("SIGKILL"); } catch {} try { fs.rmSync(dir, {recursive: true, force: true}); } catch {} });
const cli = (...a) => { const r = spawnSync(process.execPath, [RUN, ...a, "--port", String(port)], {encoding: "utf8", cwd: tmpdir()}); if (r.status !== 0) throw new Error(a.join(" ") + ": " + r.stderr + r.stdout); };

child = await new Promise((ok, bad) => {
  const c = spawn(process.execPath, [RUN, "--no-claude", "--web", "none", "--port", String(port), "--jobs-dir", path.join(dir, "jobs")], {env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9"}, stdio: ["ignore", "pipe", "pipe"]});
  let text = ""; const t = setTimeout(() => bad(new Error("bridge did not start: " + text.slice(-400))), 15000);
  const on = d => { text += d; if (/jobs:/.test(text)) { clearTimeout(t); ok(c); } };
  c.stdout.on("data", on); c.stderr.on("data", on);
});
const WORDS = "The build is signed and the store record waits on you; nothing else is blocked, and the next step starts once it lands.";
const sizes = {6: [600, 400], 12: [300, 900], 18: [1200, 300], 24: [160, 96], 30: [800, 800]};
fs.mkdirSync(path.join(dir, "pics"));
for (let i = 1; i <= 36; i++) {
  const a = ["--say", `Note ${i}: ` + WORDS.slice(0, 30 + (i * 37) % (WORDS.length - 30)), "--app", "chat"];
  if (sizes[i]) { const f = path.join(dir, "pics", `p${i}.png`); fs.writeFileSync(f, pngOf(...sizes[i])); a.push("--image", f); }
  cli(...a);
}

const b = await launch();
let pics = 0;
const pump = (async () => {
  let seen = 0;
  for (;;) {
    for (; seen < b.events.length; seen++) {
      const e = b.events[seen];
      if (e.method !== "Fetch.requestPaused") continue;
      const p = e.params, pic = /\/v1\/(images|shots)\//.test(p.request.url);
      if (pic) pics++;
      (async () => {
        let len = 0;
        try { const body = await b.send("Fetch.getResponseBody", {requestId: p.requestId}); len = body.base64Encoded ? Math.floor(body.body.length * 3 / 4) : Buffer.byteLength(body.body); } catch {}
        await sleep(2000 + len / 50 + (pic ? 5000 : 0));
        try { await b.send("Fetch.continueRequest", {requestId: p.requestId}); } catch {}
      })();
    }
    if (b.closed) return;
    await sleep(20);
  }
})();
const ev = s => b.evalJs(s);
const url = `http://127.0.0.1:${port}/board/#/chat`;
const has = text => ev(`[...document.querySelectorAll('[data-testid="ai.chat.log"] .bubble')].some(x => (x.textContent || "").includes(${JSON.stringify(text)}))`).catch(() => false);
const out = [];
try {
  await b.send("Fetch.enable", {patterns: [{urlPattern: "*/v1/*", requestStage: "Response"}]});
  await b.send("Emulation.setDeviceMetricsOverride", {width: 390, height: 844, deviceScaleFactor: 2, mobile: true});
  await b.send("Emulation.setTouchEmulationEnabled", {enabled: true, maxTouchPoints: 5});
  for (let k = 1; k <= opens; k++) {
    await b.send("Page.navigate", {url: "about:blank"});
    pics = 0;
    const t0 = Date.now();
    await b.send("Page.navigate", {url});
    for (let i = 0; i < 100; i++) { if (await ev(`(() => { const t = document.querySelector('[data-testid="board.tab.chat"]'); if (!t) return false; if (!t.classList.contains("sel")) t.click(); return true; })()`).catch(() => false)) break; await sleep(50); }
    while (!(await has("Note 36:")) && Date.now() - t0 < 90000) await sleep(100);
    const drawn = Date.now() - t0;
    await sleep(1000);
    const word = `Note ${100 + k}: said once the chat was drawn.`;
    const t1 = Date.now();
    cli("--say", word, "--app", "chat");
    while (!(await has(word.slice(0, 9))) && Date.now() - t1 < 120000) await sleep(100);
    const r = {open: k, chatDrawnMs: drawn, newNoteMs: Date.now() - t1, pictureFetches: pics};
    await sleep(12000); // the pictures land before the next open
    r.pictureFetchesAll = pics;
    out.push(r);
    console.log(JSON.stringify(r));
  }
} finally {
  b.closed = true;
  await b.close();
  child.kill();
}
process.exit(0);
