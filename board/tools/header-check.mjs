// board/tools/header-check.mjs (msg #750): real-pixel proof that a phone's board header is one row (the title, the
// connection label, the gear and ?), from a HEADLESS Brave or Chrome (shots.mjs launch). Point it at a THROWAWAY bridge
// (node board/tools/dev.mjs <port>); never 8787 or 8788. Writes a picture per width; exit 1 on a failure.
//   node board/tools/header-check.mjs <port> [out dir]
import fs from "node:fs";
import path from "node:path";
import {launch} from "./shots.mjs";

const sleep = ms => new Promise(r => setTimeout(r, ms));

// msg #750: on a phone the header is one row: the title, the connection label (dot and word, the longest "Direct · VPN"
// sent as the app would), the gear and ?; nothing off screen.
async function headerRun(port, out) {
  fs.mkdirSync(out, {recursive: true});
  const b = await launch();
  const url = `http://127.0.0.1:${port}/board/`;
  let failed = 0;
  const say = (ok, what, got) => { if (!ok) failed++; console.log(`${ok ? "ok    " : "FAILED"} ${what}${ok ? "" : ": " + JSON.stringify(got)}`); };
  const ROAD = `window.dispatchEvent(new CustomEvent("nr-native", {detail: {kind: "road", road: "direct", host: "mac.tail1234.ts.net"}}))`;
  const MEASURE = `JSON.stringify((() => { const r = s => { const e = document.querySelector(s); if (!e) return null; const x = e.getBoundingClientRect(); return {x: Math.round(x.left), y: Math.round(x.top), w: Math.round(x.width), h: Math.round(x.height), mid: Math.round(x.top + x.height / 2)}; };
    return {top: r(".top"), brand: r('[data-testid="board.brand"]'), conn: r('[data-testid="board.conn"]'), gear: r('[data-testid="board.settingsBtn"]'), help: r('[data-testid="board.keys"]'),
      word: (document.querySelector('[data-testid="board.connWord"]') || {}).textContent, vw: innerWidth,
      statusEmpty: !document.querySelector(".status").children.length, statusShown: getComputedStyle(document.querySelector(".status")).display !== "none"}; })())`;
  try {
    for (const w of [320, 375, 390, 430]) for (const vpn of [false, true]) {
      await b.send("Emulation.setDeviceMetricsOverride", {width: w, height: 800, deviceScaleFactor: 2, mobile: true});
      await b.send("Page.navigate", {url}); await sleep(3000);
      if (vpn) { await b.evalJs(ROAD); await sleep(300); }
      const m = JSON.parse(await b.evalJs(MEASURE));
      const f = path.join(out, `header-${w}${vpn ? "-vpn" : ""}.png`);
      fs.writeFileSync(f, Buffer.from((await b.send("Page.captureScreenshot", {format: "png", clip: {x: 0, y: 0, width: w, height: m.top.h + 60, scale: 1}})).data, "base64"));
      console.log(`       ${w}${vpn ? " (VPN)" : ""}: "${m.word}" header ${m.top.h} px  picture ${f}`);
      const items = [m.brand, m.conn, m.gear, m.help];
      say(items.every(Boolean) && items.every(r => Math.abs(r.mid - m.conn.mid) <= 6) && items.every(r => r.x + r.w <= m.vw) && !(m.statusEmpty && m.statusShown),
        `${w} px${vpn ? ", Direct · VPN" : ""}: one row (title, "${m.word}", gear, ?), all on screen; the status line only when it has words`, m);
      if (!m.statusEmpty) {   // the same page with nothing to say (Claude listening, nothing waiting): one row in all
        // emptied and measured in one go (the next render puts the words back)
        const h = JSON.parse(await b.evalJs(`(() => { document.querySelector(".status").replaceChildren(); return ${MEASURE}; })()`)).top.h;
        say(h <= 56, `${w} px: with nothing in the status line the header is one row (${h} px)`, h);
      }
      say(m.word === (vpn ? "Direct · VPN" : "Direct"), `${w} px: the label says how this device reaches the bridge`, m.word);
    }
  } finally { await b.close(); }
  return failed;
}

const port = +process.argv[2];
if (!port || port === 8787 || port === 8788) { console.error("usage: node board/tools/header-check.mjs <port of a throwaway bridge> [out dir]"); process.exit(2); }
process.exit(await headerRun(port, process.argv[3] || "shots") ? 1 : 0);
