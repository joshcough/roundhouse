// board/tools/plan-drag.mjs (to-do #2523): a card dragged on the Plan tab, with a real mouse and a real finger. Starts a
// THROWAWAY bridge (its own port and temp state; never 8787 or 8788) and drags in headless Chrome at 1280 px (mouse),
// 390 and 320 px (touch), a to-do in Up next and a story in Story order. Each time:
//   mid-drag the picked card's box is where the pointer took it, above the others, and the others have slid apart: a gap
//   of its height, clear of every other card, with the dashed slot in it; let go, no frame moves a card anywhere but
//   towards its place; the new order is drawn, and still there after a reload (the bridge saved it).
// Also: Escape puts the card back and saves nothing; held still near the lane's foot the list scrolls and the card stays
// under the pointer; the arrow keys and the touch arrows still move a row; reduced motion: the card moves, nothing slides.
//   node board/tools/plan-drag.mjs [port=24651] [out dir=plan-drag-shots] [--serve]
// Exit 1 on a failure. --serve: the seeded bridge alone, for a reviewer to walk.
import {spawn, spawnSync} from "node:child_process";
import fs from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {launch} from "./shots.mjs";
import {seed} from "./seed.mjs";

const args = process.argv.slice(2).filter(a => !a.startsWith("--"));
const port = +(args[0] || 24651);
const out = path.resolve(args[1] || "plan-drag-shots");
if (port === 8787 || port === 8788) { console.error("plan-drag.mjs never runs on a live bridge's port"); process.exit(1); }
const RUN = fileURLToPath(new URL("../../tests/helpers/run-bridge.mjs", import.meta.url));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const dir = fs.mkdtempSync(path.join(tmpdir(), "nr-plandrag-"));
let child = null;
process.on("exit", () => { try { if (child && child.exitCode === null) child.kill("SIGKILL"); } catch {} try { fs.rmSync(dir, {recursive: true, force: true}); } catch {} });
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => process.exit(1));

function startBridge() {
  return new Promise((ok, bad) => {
    const c = spawn(process.execPath, [RUN, "--no-claude", "--web", "none", "--port", String(port), "--jobs-dir", path.join(dir, "jobs")], {env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9"}, stdio: ["ignore", "pipe", "pipe"]});
    let text = ""; const t = setTimeout(() => bad(new Error("bridge did not start: " + text.slice(-400))), 30000);
    const on = d => { text += d; if (/jobs:/.test(text)) { clearTimeout(t); ok(c); } };
    c.stdout.on("data", on); c.stderr.on("data", on);
    c.on("exit", code => { clearTimeout(t); if (!/jobs:/.test(text)) bad(new Error("bridge exited " + code + ": " + text.slice(-400))); });
  });
}

// to-dos of Claude's own, ready to start: Up next's drag list (seed()'s mostly wait on something)
function readyTodos() {
  for (const [title, about] of [["Fix the flaky sync test", ""], ["Tidy the log lines", "Why: the sync log prints the same line four times a second, so the one that matters scrolls away before anyone can read it."], ["Rename the Work tab's filter", ""], ["Update the setup guide", ""], ["Drop the old export button", ""], ["Check the store pictures", ""]]) {
    const r = spawnSync(process.execPath, [RUN, "--todo-add", title, "--kind", "for-claude", ...(about ? ["--detail", about] : ["--no-detail"]), "--port", String(port)], {encoding: "utf8", cwd: tmpdir()});
    if (r.status !== 0) throw new Error("--todo-add: " + r.stderr + r.stdout);
  }
}

const fails = [];
const check = (ok, what, seen) => { console.log((ok ? "ok   " : "FAIL ") + what + (ok || seen === undefined ? "" : "  " + JSON.stringify(seen))); if (!ok) fails.push(what); };
const near = (a, b, d = 2) => Math.abs(a - b) <= d;

async function main() {
  child = await startBridge();
  seed(port);
  readyTodos();
  const url = `http://127.0.0.1:${port}/board/#/plan`;
  if (process.argv.includes("--serve")) { console.log(`board: ${url}`); await new Promise(() => {}); }
  fs.mkdirSync(out, {recursive: true});
  const b = await launch();
  const ev = s => b.evalJs(s);
  const shot = async name => { const s = await b.send("Page.captureScreenshot", {format: "png"}); const f = path.join(out, name + ".png"); fs.writeFileSync(f, Buffer.from(s.data, "base64")); console.log("     " + f); };
  const waitFor = async (expr, ms = 15000) => { for (let i = 0; i < ms / 100; i++) { if (await ev(expr).catch(() => false)) return true; await sleep(100); } return false; };
  // one drag list on screen: each row's ref, box and mark, the slot, and where the list starts (the lane may scroll mid-drag)
  const look = list => ev(`(() => { const rs = [...document.querySelectorAll(".plan-drag-${list} .plan-drag-row")]; if (!rs.length) return null; const box = rs[0].parentElement, bs = getComputedStyle(box, "::before"), bt = box.getBoundingClientRect().top;
    return {at: bt, dragging: box.dataset.cardDrag === "on", slot: box.dataset.cardDrag === "on" ? {y: bt + parseFloat(bs.translate.split(" ")[1] || "0"), h: parseFloat(bs.height)} : null,
      rows: rs.map(r => { const c = r.getBoundingClientRect(); return {ref: r.dataset.testid.replace(/^.*\\.drag\\./, ""), x: c.left, y: c.top, w: c.width, h: c.height, mark: r.dataset.card || "", z: getComputedStyle(r).zIndex}; })}; })()`);
  const order = async list => ((await look(list)) || {rows: []}).rows.map(r => r.ref);
  const grip = (list, i) => ev(`(() => { const r = document.querySelectorAll(".plan-drag-${list} .plan-drag-row")[${i}], g = r.querySelector(".plan-grip").getBoundingClientRect(); return {x: g.left + g.width / 2, y: g.top + g.height / 2, w: g.width, h: g.height}; })()`);
  // the drag list scrolled so that its first rows are in the middle of the lane
  const show = (list, at = "center") => ev(`(document.querySelectorAll(".plan-drag-${list} .plan-drag-row")[0].scrollIntoView({block: "${at}"}), true)`);
  // every frame's box of each row, by ref, until stop(): what his eye sees from the drop on
  const record = list => ev(`(() => { window.__rec = []; window.__on = true; const f = () => { if (!window.__on) return; window.__rec.push([...document.querySelectorAll(".plan-drag-${list} .plan-drag-row")].map(r => [r.dataset.testid.replace(/^.*\\.drag\\./, ""), Math.round(r.getBoundingClientRect().top - r.parentElement.getBoundingClientRect().top)])); requestAnimationFrame(f); }; f(); return true; })()`);
  const stop = () => ev(`(() => { window.__on = false; return window.__rec; })()`);
  const pointer = touch => ({
    down: p => touch ? b.send("Input.dispatchTouchEvent", {type: "touchStart", touchPoints: [p]}) : b.send("Input.dispatchMouseEvent", {type: "mousePressed", ...p, button: "left", buttons: 1, clickCount: 1}),
    move: p => touch ? b.send("Input.dispatchTouchEvent", {type: "touchMove", touchPoints: [p]}) : b.send("Input.dispatchMouseEvent", {type: "mouseMoved", ...p, button: "left", buttons: 1}),
    up: p => touch ? b.send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []}) : b.send("Input.dispatchMouseEvent", {type: "mouseReleased", ...p, button: "left", buttons: 0, clickCount: 1}),
  });
  const slide = async (P, from, dy, steps = 12) => { for (let i = 1; i <= steps; i++) { await P.move({x: from.x, y: from.y + dy * i / steps}); await sleep(16); } };
  const open = async (w, h, touch) => {
    await b.send("Emulation.setDeviceMetricsOverride", {width: w, height: h, deviceScaleFactor: touch ? 2 : 1, mobile: touch});
    await b.send("Emulation.setTouchEmulationEnabled", {enabled: touch, maxTouchPoints: touch ? 5 : 1});
    await b.send("Page.navigate", {url: "about:blank"});
    await b.send("Page.navigate", {url});
    const up = await waitFor(`(() => { const t = document.querySelector('[data-testid="board.tab.plan"]') || document.querySelector('[data-testid="board.showTab.plan"]'); const seen = () => [...document.querySelectorAll(".plan-drag-row .plan-grip")].filter(g => g.getClientRects().length).length > 3; if (t && !seen()) t.click(); return seen(); })()`, 20000);
    await sleep(400);
    return up;
  };

  try {
    for (const [w, h, touch] of [[1280, 800, false], [390, 844, true], [320, 568, true]]) {
      const tag = w + (touch ? " touch" : " mouse"), P = pointer(touch);
      check(await open(w, h, touch), `${tag}: the Plan has rows with grips`);
      if (touch) { const g = await grip("todo", 0); check(g.w >= 44 && g.h >= 44, `${tag}: the grip is 44 px`, g); }
      check(await ev(`document.documentElement.scrollWidth <= innerWidth`), `${tag}: nothing wider than the screen`);
      for (const list of ["todo", "stories"]) {
        const name = `${tag}, ${list}`;
        await show(list); await sleep(200);
        const a = await look(list), g = await grip(list, 0);
        if (a.rows.length < 3) { check(false, `${name}: three rows to drag among`, a); continue; }
        // the first card down until its foot is past the second's middle
        const [one, two] = a.rows;
        const far = Math.max(12, Math.round(two.y + two.h / 2 - (one.y + one.h)) + 10);
        await P.down(g); await sleep(60);
        check(await ev(`document.querySelector(".plan-drag-${list} .plan-drag-row").classList.contains("dragging")`), `${name}: the grip shows it is pressed before anything moves`);
        await slide(P, g, far); await sleep(280);
        const m = await look(list), held = m.rows[0], next = m.rows[1];
        check(m.dragging && held.mark === "held", `${name}: the card is held`, m);
        check(near(held.y + held.h / 2, one.y + one.h / 2 + far, 3), `${name}: the card's box moved with the pointer (${far} px)`, {held, one});
        check(held.w > one.w && +held.z > 0, `${name}: it is lifted: a little larger, over the others`, {held, one});
        check(near(next.y - m.at, one.y - a.at, 2), `${name}: the next card slid up into its place`, {next, one});
        check(m.slot && near(m.slot.h, one.h, 2) && m.rows.slice(1).every(r => r.y + r.h <= m.slot.y + 1 || r.y >= m.slot.y + m.slot.h - 1), `${name}: a gap of the card's height is open, clear of every other card`, m);
        await shot(`${w}-${list}-mid`);
        await record(list); await P.up({x: g.x, y: g.y + far});
        const want = [a.rows[1].ref, a.rows[0].ref, ...a.rows.slice(2).map(r => r.ref)];
        check(await waitFor(`!document.querySelector("[data-card-drag]") && !document.querySelector('.plan-grip[aria-disabled="true"]')`, 8000), `${name}: it settled and the move was saved`);
        await sleep(300);
        const frames = await stop(), now = await order(list);
        check(JSON.stringify(now) === JSON.stringify(want), `${name}: the new order is drawn`, {now, want});
        // from the drop on, each card only comes nearer its place (2 px of rounding; the note under the card adds a line below it)
        const end = Object.fromEntries(frames.at(-1)), jumps = [];
        for (const ref of want.slice(0, 2)) { let best = Infinity; for (const f of frames) { const off = Math.abs(Object.fromEntries(f)[ref] - end[ref]); if (off > best + 2) jumps.push({ref, off, best}); best = Math.min(best, off); } }
        check(frames.length > 5 && jumps.length === 0, `${name}: no card jumped on the way (${frames.length} frames)`, jumps.slice(0, 5));
        await shot(`${w}-${list}-dropped`);
        await open(w, h, touch);
        check(JSON.stringify(await order(list)) === JSON.stringify(want), `${name}: the order is still there after a reload`);
      }
      // let go on its own spot: nothing saved
      { await show("todo"); await sleep(200); const was = await order("todo"), g = await grip("todo", 1);
        await P.down(g); await slide(P, g, 8, 4); await sleep(100); await P.up({x: g.x, y: g.y + 8}); await sleep(400);
        const l = await look("todo"); check(!l.dragging && l.rows.every(r => !r.mark) && JSON.stringify(l.rows.map(r => r.ref)) === JSON.stringify(was), `${tag}: let go on its own spot, it goes back`, l); }
      if (touch) {
        const was = await order("todo"); await ev(`(document.querySelectorAll(".plan-drag-todo .plan-drag-row")[0].querySelectorAll(".plan-move-btn")[1].click(), true)`);
        check(await waitFor(`[...document.querySelectorAll(".plan-drag-todo .plan-drag-row")][1].dataset.testid.endsWith(${JSON.stringify("." + was[0])})`, 5000), `${tag}: the down arrow still moves a row one place`);
      } else {
        // Escape
        { const was = await order("todo"), g = await grip("todo", 0); await P.down(g); await slide(P, g, 140); await sleep(200);
          check((await look("todo")).rows[0].mark === "held", `${tag}: held, before Escape`);
          for (const type of ["keyDown", "keyUp"]) await b.send("Input.dispatchKeyEvent", {type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27});
          await sleep(400); const l = await look("todo"); await P.up({x: g.x, y: g.y + 140}); await sleep(300);
          check(!l.dragging && JSON.stringify(await order("todo")) === JSON.stringify(was), `${tag}: Escape puts it back and saves nothing`, l); }
        // the arrow keys on a grip
        { const was = await order("todo"); await ev(`(document.querySelectorAll(".plan-drag-todo .plan-grip")[0].focus(), true)`);
          for (const type of ["keyDown", "keyUp"]) await b.send("Input.dispatchKeyEvent", {type, key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40});
          check(await waitFor(`[...document.querySelectorAll(".plan-drag-todo .plan-drag-row")][1].dataset.testid.endsWith(${JSON.stringify("." + was[0])})`, 5000), `${tag}: the down arrow key still moves a row one place`); }
      }
      // held still near the lane's foot (a short window): the lane scrolls by itself and the card stays under the pointer
      { await open(w, 420, touch); await show("todo"); await sleep(300);
        const top = `(() => { let e = document.querySelector(".plan-drag-todo"); while (e && !(e.scrollHeight > e.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(e).overflowY))) e = e.parentElement; return (e || document.scrollingElement).scrollTop; })()`;
        const g = await grip("todo", 0), one = (await look("todo")).rows[0], t0 = await ev(top), to = 412;
        await P.down(g); await slide(P, g, to - g.y); await sleep(700);
        const t1 = await ev(top), l = await look("todo"), held = l.rows[0];
        check(t1 > t0 + 40, `${tag}: held near the foot, the lane scrolls by itself (${Math.round(t1 - t0)} px)`, {t0, t1, g});
        const foot = Math.max(...l.rows.map(r => r.y + r.h));
        check(near(held.y + held.h / 2 - to, one.y + one.h / 2 - g.y, 4) || near(foot, held.y + held.h, 14), `${tag}: the card is still under the pointer, or at the list's end`, {held, one, g, foot});
        await shot(`${w}-scrolling`);
        if (touch) await b.send("Input.dispatchTouchEvent", {type: "touchCancel", touchPoints: []}); else { for (const type of ["keyDown", "keyUp"]) await b.send("Input.dispatchKeyEvent", {type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27}); await P.up({x: g.x, y: to}); }
        await sleep(400); check(!(await look("todo")).dragging, `${tag}: cancelled, every mark is gone`); }
    }
    // reduced motion
    { await b.send("Emulation.setEmulatedMedia", {features: [{name: "prefers-reduced-motion", value: "reduce"}]});
      await open(1280, 800, false); await show("todo"); await sleep(200);
      const P = pointer(false), g = await grip("todo", 0), one = (await look("todo")).rows[0];
      await P.down(g); await slide(P, g, 60); const l = await look("todo"), held = l.rows[0];
      check(near(held.y, one.y + 60) && near(held.w, one.w, 0.5), "reduced motion: the card still follows the pointer, not scaled", {held, one});
      check(await ev(`[...document.querySelectorAll(".plan-drag-todo .plan-drag-row")].every(r => parseFloat(getComputedStyle(r).transitionDuration) === 0)`), "reduced motion: nothing slides");
      await P.up({x: g.x, y: g.y + 60}); await sleep(600); check(!(await look("todo")).dragging, "reduced motion: it lands"); }
    const errs = b.events.filter(e => e.method === "Runtime.exceptionThrown" || (e.method === "Log.entryAdded" && /Content Security/.test(e.params.entry.text)));
    check(errs.length === 0, "no error and no CSP refusal in the page", errs.slice(0, 2));
  } finally { await b.close(); }
  console.log(fails.length ? `${fails.length} failed` : "all passed");
  process.exit(fails.length ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
