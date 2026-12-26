// board/tools/pic-zoom.mjs (to-do #3412): zooming in the full-screen picture viewer, by hand. Starts a THROWAWAY bridge
// (its own port and temp state; never 8787 or 8788) with one note that carries a tall and a big comparison sheet of small
// scenes and a photo, and walks it in headless Chrome: iPhone (375x812), iPad (1376x1032 and 1032x1376) with real touches
// (two fingers: Input.dispatchTouchEvent), and 1440x900 with ctrl + wheel, wheel, a mouse, the keys and Safari's gesture
// events. What it holds to: the dot under the fingers stays under them; two fingers carry the picture; a zoomed picture
// never goes on or closes; Whole picture brings it back; the buttons are 44 px, on the screen and never on the picture.
//   node board/tools/pic-zoom.mjs [port=24643] [out dir=pic-zoom-shots]
//   node board/tools/pic-zoom.mjs <port> --serve [picture...]   (the bridge alone, with these pictures, for a reviewer)
// Exit 1 on a failure.
import {spawn, spawnSync} from "node:child_process";
import fs from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {launch} from "./shots.mjs";

const serve = process.argv.indexOf("--serve");
const port = +(process.argv[2] || 24643);
if (port === 8787 || port === 8788) { console.error("pic-zoom.mjs never runs on a live bridge's port"); process.exit(1); }
const out = path.resolve(serve < 0 && process.argv[3] || "pic-zoom-shots");
const RUN = fileURLToPath(new URL("../../tests/helpers/run-bridge.mjs", import.meta.url));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const dir = fs.mkdtempSync(path.join(tmpdir(), "nr-piczoom-"));
let child = null;
process.on("exit", () => { try { if (child && child.exitCode === null) child.kill("SIGKILL"); } catch {} try { fs.rmSync(dir, {recursive: true, force: true}); } catch {} });
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(sig, () => process.exit(1));

const startBridge = () => new Promise((ok, bad) => {
  const c = spawn(process.execPath, [RUN, "--no-claude", "--web", "none", "--port", String(port), "--jobs-dir", path.join(dir, "jobs")], {env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9"}, stdio: ["ignore", "pipe", "pipe"]});
  let text = ""; const t = setTimeout(() => bad(new Error("bridge did not start: " + text.slice(-400))), 15000);
  const on = d => { text += d; if (/jobs:/.test(text)) { clearTimeout(t); ok(c); } };
  c.stdout.on("data", on); c.stderr.on("data", on);
  c.on("exit", code => { clearTimeout(t); bad(new Error("bridge exited " + code + ": " + text.slice(-400))); });
});
const say = (words, ...pics) => { const r = spawnSync(process.execPath, [RUN, "--say", words, "--app", "chat", ...pics.flatMap(p => ["--image", p]), "--port", String(port)], {encoding: "utf8", cwd: tmpdir()}); if (r.status !== 0) throw new Error(r.stderr + r.stdout); };

// a sheet of cols x rows pixel-art scenes, each with its number; or a photo (soft colours, grain, saved as JPEG)
const PAINT = `(w, h, cols, rows) => {
  const c = document.createElement("canvas"); c.width = w; c.height = h; const x = c.getContext("2d");
  if (!cols) {
    const g = x.createLinearGradient(0, 0, w, h); g.addColorStop(0, "#6b8fb5"); g.addColorStop(1, "#c98d5a"); x.fillStyle = g; x.fillRect(0, 0, w, h);
    const d = x.getImageData(0, 0, w, h); for (let i = 0; i < d.data.length; i++) if (i % 4 < 3) d.data[i] += Math.random() * 14 - 7; x.putImageData(d, 0, 0);
    return c.toDataURL("image/jpeg", .9).split(",")[1];
  }
  x.fillStyle = "#10142a"; x.fillRect(0, 0, w, h);
  const cw = w / cols, ch = h / rows, p = 4;
  for (let r = 0; r < rows; r++) for (let k = 0; k < cols; k++) {
    const n = r * cols + k, X = Math.round(k * cw + 12), Y = Math.round(r * ch + 40), W = Math.round((cw - 24) / p), H = Math.round((ch - 52) / p);
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      const ground = j > H * .7 + Math.sin(i / 9 + n) * 4, tree = Math.hypot((i % 30) - 15, j - H * .55) < 9 + n % 4, sun = Math.hypot(i - W * .8, j - H * .2) < 7;
      x.fillStyle = "hsl(" + (tree ? 120 + n * 9 : ground ? 30 + n * 12 : sun ? 48 : 215 + n * 7) + " " + (sun ? 90 : 45) + "% " + (sun ? 70 : tree ? 30 + ((i ^ j) & 3) * 4 : ground ? 28 + ((i * 7 + j * 3) & 7) * 2 : 34 - Math.floor(j / 6)) + "%)";
      x.fillRect(X + i * p, Y + j * p, p, p);
    }
    x.fillStyle = "#e4c36a"; x.font = "bold 26px monospace"; x.fillText("scene " + (n + 1), X, Y - 10);
  }
  return c.toDataURL("image/png").split(",")[1];
}`;

const fails = [];
const check = (ok, what, got) => { console.log((ok ? "ok   " : "FAIL ") + what + (ok || got === undefined ? "" : ": " + JSON.stringify(got))); if (!ok) fails.push(what); };

async function main() {
  child = await startBridge();
  const url = `http://127.0.0.1:${port}/board/#/chat`;
  if (serve >= 0) { say("Here are the pictures.", ...process.argv.slice(serve + 1)); console.log(`board: ${url}`); await new Promise(() => {}); }
  fs.mkdirSync(out, {recursive: true});
  const b = await launch();
  try {
    const files = [];
    for (const [i, a] of [[1072, 1884, 2, 4], [2176, 1910, 4, 4], [1600, 1067, 0, 0]].entries()) { const f = path.join(dir, `p${i + 1}.${a[2] ? "png" : "jpg"}`); fs.writeFileSync(f, Buffer.from(await b.evalJs(`(${PAINT})(${a})`), "base64")); files.push(f); }
    say("Three pictures.", ...files);
    const js = async e => { const r = await b.evalJs(`JSON.stringify(${e})`); return r === undefined ? null : JSON.parse(r); };
    const q = id => `document.querySelector('[data-testid="${id}"]')`;
    const until = async (e, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (await b.evalJs(`!!(${e})`).catch(() => false)) return true; return false; };
    const png = async name => { const s = await b.send("Page.captureScreenshot", {format: "png"}); fs.writeFileSync(path.join(out, name + ".png"), Buffer.from(s.data, "base64")); };
    // where the picture is; dot: which of its own dots lies at a place on the screen
    const see = () => js(`(() => { const v = ${q("board.picViewer")}; if (!v) return null; const i = v.querySelector(".pic-viewer-slide.cur img"), r = i.getBoundingClientRect(), s = ${q("board.picViewer.stage")}.getBoundingClientRect(); const k = /scale\\(([\\d.]+)\\)/.exec(i.style.transform);
      return {x: r.left, y: r.top, w: r.width, h: r.height, nw: i.naturalWidth, zoom: k ? +k[1] : 1, dots: getComputedStyle(i).imageRendering, stage: {x: s.left, y: s.top, w: s.width, h: s.height, cx: s.left + s.width / 2, cy: s.top + s.height / 2}, count: (${q("board.picViewer.count")} || {}).textContent, off: Object.fromEntries(["out", "in", "whole"].map(z => [z, document.querySelector('[data-pic-zoom="' + z + '"]').getAttribute("aria-disabled") === "true"])), page: visualViewport.scale}; })()`);
    const dot = (s, p) => ({x: (p.x - s.x) * s.nw / s.w, y: (p.y - s.y) * s.nw / s.w});
    const same = (s0, p0, s1, p1) => { const a = dot(s0, p0), c = dot(s1, p1), px = s1.w / s1.nw; return Math.hypot(a.x - c.x, a.y - c.y) * px < 2.5; }; // within 2.5 px of the screen
    const touch = (type, pts) => b.send("Input.dispatchTouchEvent", {type, touchPoints: pts.map(([x, y], id) => ({x, y, id}))});
    // (touchEnd with a point lifts that finger only)
    const fingers = async (from, to, {steps = 12, ms = 16, hold = 0} = {}) => { // every finger from its place to its other place
      await touch("touchStart", [from[0]]); if (from[1]) await touch("touchStart", from);
      for (let i = 1; i <= steps; i++) { await touch("touchMove", from.map((f, k) => [f[0] + (to[k][0] - f[0]) * i / steps, f[1] + (to[k][1] - f[1]) * i / steps])); await sleep(ms); }
      if (hold) await sleep(hold);
      if (from[1]) await touch("touchEnd", [to[0]]);
      await touch("touchEnd", []); await sleep(60);
    };
    const tap = async (x, y) => { await touch("touchStart", [[x, y]]); await sleep(30); await touch("touchEnd", []); };
    const twice = async (x, y) => { await tap(x, y); await sleep(80); await tap(x, y); await sleep(450); };
    const mouse = (type, x, y, more = {}) => b.send("Input.dispatchMouseEvent", {type, x, y, button: "left", clickCount: 1, ...more});
    const click = async (x, y, n = 1) => { await mouse("mousePressed", x, y, {clickCount: n}); await mouse("mouseReleased", x, y, {clickCount: n}); };
    const wheel = (x, y, deltaX, deltaY, ctrl = false) => b.send("Input.dispatchMouseEvent", {type: "mouseWheel", x, y, deltaX, deltaY, modifiers: ctrl ? 2 : 0});
    const press = async (k, code, text) => { await b.send("Input.dispatchKeyEvent", {type: "keyDown", key: k, windowsVirtualKeyCode: code, ...(text ? {text} : {})}); await b.send("Input.dispatchKeyEvent", {type: "keyUp", key: k, windowsVirtualKeyCode: code}); await sleep(300); };
    const button = async z => { const r = await js(`(() => { const r = document.querySelector('[data-pic-zoom="${z}"]').getBoundingClientRect(); return {x: r.left + r.width / 2, y: r.top + r.height / 2}; })()`); return r; };
    const load = async (w, h, isTouch) => {
      await b.send("Emulation.setDeviceMetricsOverride", {width: w, height: h, deviceScaleFactor: isTouch ? 2 : 1, mobile: isTouch});
      await b.send("Emulation.setTouchEmulationEnabled", {enabled: isTouch, maxTouchPoints: isTouch ? 5 : 1});
      await b.send("Page.navigate", {url: "about:blank"}); await b.send("Page.navigate", {url});
      await until(`(() => { const t = ${q("board.tab.chat")}; if (t && !t.classList.contains("sel")) t.click(); return [...document.querySelectorAll('[data-testid^="ai.chat.images."] button.pic img')].filter(i => i.naturalWidth > 0).length === 3; })()`, 20000);
    };
    const open = async n => { await b.evalJs(`(document.querySelectorAll('[data-testid^="ai.chat.images."] button.pic')[${n - 1}].click(), true)`); await until(`${q("board.picViewer.img")} && ${q("board.picViewer.img")}.naturalWidth > 0`); await sleep(350); };
    const close = async () => { await b.evalJs(`(${q("board.picViewer.close")}.click(), true)`); await sleep(150); };
    const buttonsFine = async (t, s) => {
      const bs = await js(`[...document.querySelectorAll("[data-pic-zoom]")].map(e => { const r = e.getBoundingClientRect(), top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return {l: r.left, r: r.right, t: r.top, b: r.bottom, hit: e.contains(top)}; })`);
      const c = await js(`[...document.querySelectorAll(".pic-viewer-bar > button, .pic-viewer-count")].map(e => { const r = e.getBoundingClientRect(); return {l: r.left, r: r.right, t: r.top, b: r.bottom}; })`), W = await js("innerWidth"), H = await js("innerHeight");
      check(bs.length === 3 && bs.every(r => r.r - r.l >= 44 && r.b - r.t >= 44 && r.l >= 0 && r.r <= W && r.b <= H && r.hit), `${t}: three buttons of 44 px on the screen`, bs);
      check(bs.every(r => r.b <= s.stage.y + 1 || r.t >= s.stage.y + s.stage.h - 1), `${t}: none of them over the picture`, {bs, stage: s.stage});
      check(bs.every(r => c.every(o => o.r <= r.l || o.l >= r.r || o.b <= r.t || o.t >= r.b)), `${t}: nor over Close, Save or the count`, {bs, c});
    };

    for (const [w, h] of [[375, 812], [1376, 1032], [1032, 1376]]) {
      const t = `${w}x${h}`;
      await load(w, h, true); await open(1);
      let s = await see(); const whole = s, {cx, cy} = s.stage;
      await png(`${t}-whole`); await buttonsFine(t, s);
      check(s.zoom === 1 && s.off.out && s.off.whole && !s.off.in, `${t}: whole: minus and Whole picture are grey`, s.off);
      // a pinch near the picture's corner: the dot between the fingers stays there (it slipped to the middle before)
      const p = {x: s.x + s.w * .2, y: s.y + s.h * .15};
      await fingers([[p.x - 20, p.y - 20], [p.x + 20, p.y + 20]], [[p.x - 60, p.y - 60], [p.x + 60, p.y + 60]]);
      let z = await see(); check(Math.abs(z.zoom - 3) < .05 && same(s, p, z, p), `${t}: a pinch near the corner zooms there`, {z, was: dot(s, p), is: dot(z, p)});
      check(z.page === 1, `${t}: the page itself does not zoom`); await png(`${t}-corner`);
      // two fingers together: the picture goes with them
      await fingers([[cx - 40, cy], [cx + 40, cy]], [[cx - 90, cy - 100], [cx - 10, cy - 100]]); s = await see();
      check(Math.abs(s.zoom - z.zoom) < .03 && same(z, {x: cx, y: cy}, s, {x: cx - 50, y: cy - 100}), `${t}: two fingers carry the picture`, {z, s});
      // one finger: exactly as far (held still before it lifts), and a throw runs on a little and stands still
      z = s; await fingers([[cx, cy]], [[cx - 60, cy - 70]], {hold: 150}); s = await see();
      check(Math.abs(s.x - z.x + 60) <= 2 && Math.abs(s.y - z.y + 70) <= 2, `${t}: a finger moves it, and it stays where it is let go`, {dx: s.x - z.x, dy: s.y - z.y});
      z = s; await fingers([[cx, cy + 40]], [[cx, cy - 40]], {steps: 5}); await sleep(40); s = await see(); await sleep(900); const s2 = await see(); await sleep(150);
      check(s2.y < z.y - 85 && s2.y > z.y - 500 && (await see()).y === s2.y, `${t}: a throw runs on and comes to rest`, {dy: s2.y - z.y});
      // never on, never closed: hard swipes at every edge
      for (const [dx, dy] of [[-1, 0], [-1, 0], [-1, 0], [-1, 0], [1, 0], [1, 0], [1, 0], [1, 0], [0, 1], [0, 1], [0, 1], [0, 1]]) { await fingers([[cx - dx * 90, cy - dy * 150]], [[cx + dx * 90, cy + dy * 150]], {steps: 5}); await sleep(60); }
      await sleep(600); s = await see(); check(s && s.count === "1 of 3" && Math.abs(s.zoom - z.zoom) < .01, `${t}: zoomed, no swipe goes on or closes it`, s);
      check(Math.abs(s.y - whole.y) < 1.5, `${t}: it stops at the picture's own edge`, {y: s.y, whole: whole.y});
      // a double tap goes back to the whole picture; another zooms in where it is
      await twice(cx, cy); s = await see(); check(s.zoom === 1 && Math.abs(s.x - whole.x) < 1 && Math.abs(s.y - whole.y) < 1, `${t}: a double tap: the whole picture`, s);
      const d = {x: s.x + s.w * .75, y: s.y + s.h * .85}; await twice(d.x, d.y); z = await see(); check(z.zoom === 2.5 && same(s, d, z, d), `${t}: a double tap near a corner zooms in there`, z);
      // the buttons: the middle stays in the middle; plus all the way is about 8 points a dot; Whole picture
      const plus = await button("in"), minus = await button("out"), all = await button("whole");
      await tap(plus.x, plus.y); await sleep(300); s = await see(); check(Math.abs(s.zoom - 4) < .01 && same(z, {x: cx, y: cy}, s, {x: cx, y: cy}), `${t}: plus keeps the middle`, s);
      check(s.w / s.nw < 1 || s.dots === "pixelated", `${t}: past its own size a drawing has hard dots`, s); await png(`${t}-scene`);
      await tap(minus.x, minus.y); await sleep(300); const m = await see(); check(Math.abs(m.zoom - 2.5) < .01 && same(s, {x: cx, y: cy}, m, {x: cx, y: cy}), `${t}: minus too`, m);
      for (let i = 0; i < 9; i++) { await tap(plus.x, plus.y); await sleep(220); } s = await see(); check(s.off.in && Math.abs(s.w / s.nw - Math.max(8, 5 * whole.w / whole.nw)) < .05, `${t}: the largest: a dot is 8 points, and plus is grey`, s); await png(`${t}-largest`);
      await tap(all.x, all.y); await sleep(350); s = await see(); check(s.zoom === 1 && s.off.whole, `${t}: Whole picture`, s);
      // a pinch with one finger on the bar or the buttons counts too
      await fingers([[cx, all.y], [cx, all.y - 120]], [[cx, all.y], [cx, all.y - 240]]).catch(() => {}); s = await see(); if (all.y > cy) check(s && s.zoom > 1.5, `${t}: a pinch with a thumb on the row of buttons`, s);
      if (s.zoom > 1) await twice(cx, cy);
      // pinched back to whole: the finger that stays down never closes it
      await twice(cx, cy); await touch("touchStart", [[cx - 80, cy], [cx + 80, cy]]); await touch("touchMove", [[cx - 10, cy], [cx + 10, cy]]); await sleep(30); await b.send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: [{x: cx + 10, y: cy, id: 1}]}); for (let i = 1; i < 12; i++) await touch("touchMove", [[cx - 10, cy + i * 20]]); await touch("touchEnd", []); await sleep(300);
      s = await see(); check(s && s.zoom === 1 && s.count === "1 of 3", `${t}: pinched out, the finger that stays does nothing`, s);
      await twice(cx, cy); await fingers([[cx - 80, cy], [cx + 80, cy]], [[cx - 40, cy], [cx + 40, cy]], {hold: 60}); await sleep(300); s = await see(); check(s.zoom === 1, `${t}: pinched out to nearly whole, it is whole`, s);
      // whole: the swipes are as they were
      await fingers([[cx + 80, cy]], [[cx - 80, cy]], {steps: 6}); await sleep(500); s = await see(); check(s.count === "2 of 3" && s.zoom === 1, `${t}: whole, a swipe goes on`, s); await png(`${t}-sheet-2`);
      await fingers([[cx + 80, cy]], [[cx - 80, cy]], {steps: 6}); await sleep(500); await twice(cx, cy); for (let i = 0; i < 3; i++) { await tap(plus.x, plus.y); await sleep(220); } s = await see(); check(s.count === "3 of 3" && s.w > s.nw && s.dots === "auto", `${t}: a photo stays smooth`, s);
      await tap(all.x, all.y); await sleep(300); await fingers([[cx, cy - 60]], [[cx, cy + 140]]); check(await until(`!${q("board.picViewer")}`, 1500), `${t}: whole, a swipe down closes`);
    }
    // Chrome's own pinch (browser-made touches)
    await load(1032, 1376, true); await open(1);
    { const s = await see(), p = {x: Math.round(s.x + s.w * .3), y: Math.round(s.y + s.h * .3)}; await b.send("Input.synthesizePinchGesture", {x: p.x, y: p.y, scaleFactor: 2, gestureSourceType: "touch"}); await sleep(300); const z = await see(); check(z.page === 1 && z.zoom > 1.6 && same(s, p, z, p), "the browser's own pinch gesture: the picture zooms there, the page does not", z); }
    // turned: the same part in view
    { const s = await see(), m = dot(s, {x: s.stage.cx, y: s.stage.cy}); await b.send("Emulation.setDeviceMetricsOverride", {width: 1376, height: 1032, deviceScaleFactor: 2, mobile: true}); await sleep(500); const z = await see(), n = dot(z, {x: z.stage.cx, y: z.stage.cy}); check(Math.abs(z.zoom - s.zoom) < .01 && Math.hypot(m.x - n.x, m.y - n.y) < 6, "the iPad turned: the same part in the middle", {m, n}); }

    // a phone on its side, and small windows
    for (const [w, h] of [[812, 375], [667, 375], [320, 568]]) { await load(w, h, true); await open(1); await buttonsFine(`${w}x${h}`, await see()); await png(`${w}x${h}-whole`); }

    // a trackpad, a mouse, the keys
    await load(1440, 900, false); await open(1);
    let s = await see(); const {cx, cy} = s.stage, whole = s; await buttonsFine("1440x900", s); await png("1440-whole");
    const p = {x: Math.round(s.x + s.w * .15), y: Math.round(s.y + s.h * .8)};
    for (let i = 0; i < 12; i++) { await wheel(p.x, p.y, 0, -10, true); await sleep(12); } await sleep(60);
    let z = await see(); check(Math.abs(z.zoom - Math.exp(1.2)) < .05 && same(s, p, z, p), "1440: a trackpad pinch in Chrome zooms at the pointer", z); await png("1440-corner");
    await wheel(cx, cy, 30, 50); await sleep(80); s = await see(); check(Math.abs(s.x - z.x + 30) < 1 && Math.abs(s.y - z.y + 50) < 1 && s.zoom === z.zoom, "1440: two fingers sliding move the zoomed picture", {dx: s.x - z.x, dy: s.y - z.y});
    z = s; await mouse("mousePressed", cx, cy); for (let i = 1; i <= 10; i++) { await mouse("mouseMoved", cx + i * 6, cy - i * 8, {buttons: 1}); await sleep(12); } await mouse("mouseReleased", cx + 60, cy - 80); await sleep(300); s = await see(); check(Math.abs(s.x - z.x - 60) < 2 && Math.abs(s.y - z.y + 80) < 2, "1440: a mouse drag moves it", {dx: s.x - z.x, dy: s.y - z.y});
    z = s; await press("ArrowRight", 39); s = await see(); check(s.x < z.x - 40 && s.count === "1 of 3", "1440: an arrow moves the zoomed picture and does not go on", s);
    await press("0", 48, "0"); s = await see(); check(s.zoom === 1, "1440: 0: the whole picture", s);
    await press("+", 187, "+"); s = await see(); check(Math.abs(s.zoom - 1.6) < .01 && same(whole, {x: cx, y: cy}, s, {x: cx, y: cy}), "1440: + zooms in", s);
    await press("-", 189, "-"); s = await see(); check(s.zoom === 1, "1440: - zooms out", s);
    await wheel(cx, cy, 0, 90); await sleep(80); s = await see(); check(s.zoom === 1 && s.y === whole.y, "1440: over the whole picture a wheel does nothing");
    await click(p.x, p.y, 1); await sleep(80); await click(p.x, p.y, 2); await sleep(350); z = await see(); check(z.zoom === 2.5 && same(whole, p, z, p), "1440: a double click zooms in there", z); await press("0", 48, "0");
    await press("ArrowRight", 39); await sleep(300); s = await see(); check(s.count === "2 of 3", "1440: whole, an arrow goes on", s); await press("ArrowLeft", 37); await sleep(300);
    // Safari on the Mac: gesturestart, gesturechange (scale since the start), gestureend at the pointer
    s = await see();
    const kept = await js(`(() => { const t = document.querySelector(".pic-viewer-slide.cur img"), at = (type, scale) => { const e = new Event(type, {bubbles: true, cancelable: true}); Object.assign(e, {scale, clientX: ${p.x}, clientY: ${p.y}}); return !t.dispatchEvent(e); }; return [at("gesturestart", 1), at("gesturechange", 1.4), at("gesturechange", 2.2), at("gesturechange", 3), at("gestureend", 3)]; })()`);
    z = await see(); check(kept.every(Boolean) && Math.abs(z.zoom - 3) < .01 && same(s, p, z, p), "1440: a trackpad pinch in Safari zooms at the pointer, and not the page", {kept, z});
    await close();
    const bad = b.events.filter(e => e.method === "Runtime.exceptionThrown" || (e.method === "Log.entryAdded" && /Content Security/.test(e.params.entry.text))); check(bad.length === 0, "no error in the page", bad.slice(0, 2));
  } finally { await b.close(); }
  console.log(fails.length ? `${fails.length} failed` : "all passed");
  process.exit(fails.length ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
