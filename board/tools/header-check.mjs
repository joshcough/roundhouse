// board/tools/header-check.mjs (msg #750): real-pixel proof that a phone's board header is one row (the title, the
// connection label, the gear and ?), from a HEADLESS Brave or Chrome (shots.mjs launch). Point it at a THROWAWAY bridge
// (node board/tools/dev.mjs <port>); never 8787 or 8788. Writes a picture per width; exit 1 on a failure.
//   node board/tools/header-check.mjs <port> [out dir] [browser binary, e.g. a Playwright Chromium]
import fs from "node:fs";
import path from "node:path";
import {launch} from "./shots.mjs";

const sleep = ms => new Promise(r => setTimeout(r, ms));

// msg #750: on a phone the header is one row: the title, the connection label (dot and word, the longest "Direct · VPN"
// sent as the app would), the gear and ?; nothing off screen.
async function headerRun(port, out, browsers) {
  fs.mkdirSync(out, {recursive: true});
  const b = await launch(browsers);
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

// #2057: a phone under a finger (390 and 440 px, Default and Huge) with the longest top bar: the plan at 100% (and a
// monthly allotment near its limit, with dollars), "Direct · VPN", the Claude menu, the relay gauge past half the free
// day. Every control is on one row and inside the window; nothing is cut; the chip is the percent alone, Search the icon.
const now = Date.now(), DAY = 86400000;
const PLANS = {
  week: {windows: [{key: "seven_day", used: 100, resetsAt: now + 2 * DAY}, {key: "five_hour", used: 100, resetsAt: now + 3600000}, {key: "seven_day_opus", used: 100, resetsAt: now + 2 * DAY}], at: now},
  month: {windows: [{key: "spend_limit", period: "monthly", used: 91, resetsAt: Date.UTC(2027, 0, 1), usedUsd: 1365, limitUsd: 1500}], at: now},
};
const longest = plan => `(() => { const f = window.fetch.bind(window);
  window.fetch = async (...a) => { const r = await f(...a); if (!/\\/v1\\/status/.test(String(a[0] && a[0].url || a[0]))) return r;
    try { const j = await r.clone().json(); j.plan = ${JSON.stringify(plan)}; j.aiState = "live"; j.session = {clear: {ready: true}, restart: {ready: true}};
      if (j.phone) j.phone.usage = {today: 96000, limit: 100000, pct: 96, level: "error"};
      return new Response(JSON.stringify(j), {status: r.status, headers: r.headers}); } catch { return r; } }; })()`;
const ROW = `JSON.stringify((() => { const vw = innerWidth; const ctl = [...document.querySelector(".top").children].filter(e => e.matches("button, .brand") && getComputedStyle(e).display !== "none" && !["absolute", "fixed"].includes(getComputedStyle(e).position));
  return {vw, ctl: ctl.map(e => { const r = e.getBoundingClientRect(); return {id: e.dataset.testid, txt: e.innerText.trim(), x: Math.round(r.left), r: Math.round(r.right), mid: Math.round(r.top + r.height / 2), cut: e.scrollWidth > e.clientWidth + 1}; })}; })())`;
async function longestRun(port, out, browsers) {
  const b = await launch(browsers);
  let failed = 0;
  const say = (ok, what, got) => { if (!ok) failed++; console.log(`${ok ? "ok    " : "FAILED"} ${what}${ok ? "" : ": " + JSON.stringify(got)}`); };
  try {
    for (const [name, plan] of Object.entries(PLANS)) for (const w of [390, 440]) for (const size of ["default", "huge"]) {
      await b.send("Emulation.setDeviceMetricsOverride", {width: w, height: 844, deviceScaleFactor: 2, mobile: true});
      await b.send("Emulation.setTouchEmulationEnabled", {enabled: true, maxTouchPoints: 5});
      await b.send("Emulation.setEmulatedMedia", {features: [{name: "pointer", value: "coarse"}, {name: "hover", value: "none"}]});
      const id = (await b.send("Page.addScriptToEvaluateOnNewDocument", {source: `${longest(plan)}; try { localStorage.setItem("board.textSize", "${size}"); } catch {}`})).identifier;
      await b.send("Page.navigate", {url: `http://127.0.0.1:${port}/board/`}); await sleep(3000);
      await b.evalJs(`window.dispatchEvent(new CustomEvent("nr-native", {detail: {kind: "road", road: "direct", host: "mac.tail1234.ts.net"}}))`); await sleep(400);
      const m = JSON.parse(await b.evalJs(ROW));
      await b.send("Page.removeScriptToEvaluateOnNewDocument", {identifier: id});
      const f = path.join(out, `topbar-${name}-${w}-${size}.png`);
      fs.writeFileSync(f, Buffer.from((await b.send("Page.captureScreenshot", {format: "png", clip: {x: 0, y: 0, width: w, height: 120, scale: 1}})).data, "base64"));
      const ids = m.ctl.map(c => c.id), chip = m.ctl.find(c => c.id === "board.planChip"), search = m.ctl.find(c => c.id === "board.search");
      const mids = m.ctl.map(c => c.mid), tag = `${w} px ${size}, ${name}`;
      console.log(`       ${tag}: ${m.ctl.map(c => `${c.id.replace("board.", "")}[${c.txt}] ${c.x}-${c.r}`).join(" | ")}  picture ${f}`);
      say(["board.planChip", "board.conn", "board.session", "board.settingsBtn", "board.search"].every(i => ids.includes(i)), `${tag}: the chip, the connection, Claude, the gear and search are drawn`, ids);
      say(Math.max(...mids) - Math.min(...mids) <= 6, `${tag}: one row`, m.ctl);
      say(m.ctl.every(c => c.x >= 0 && c.r <= m.vw && !c.cut), `${tag}: every control inside the window, none cut`, m.ctl);
      say(!!chip && /^\d+%$/.test(chip.txt), `${tag}: the chip is the percent alone ("${chip && chip.txt}")`, chip);
      say(!!search && search.txt === "", `${tag}: search is the icon alone`, search);
    }
  } finally { await b.close(); }
  return failed;
}

const port = +process.argv[2];
if (!port || port === 8787 || port === 8788) { console.error("usage: node board/tools/header-check.mjs <port of a throwaway bridge> [out dir] [browser binary]"); process.exit(2); }
const out = process.argv[3] || "shots", browsers = process.argv[4] ? [process.argv[4]] : undefined;
process.exit((await headerRun(port, out, browsers)) + (await longestRun(port, out, browsers)) ? 1 : 0);
