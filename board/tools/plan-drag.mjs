// board/tools/plan-drag.mjs (to-do #2523): a card dragged on the Plan tab, with a real mouse and a real finger. Starts a
// THROWAWAY bridge (its own port and temp state; never 8787 or 8788) and drags in headless Chrome at 1280 px (mouse),
// 390 and 320 px (touch), a to-do in Up next and a story in Story order. Each time:
//   mid-drag the picked card's box is where the pointer took it, above the others, and the others have slid apart: a gap
//   of its height, clear of every other card, with the dashed slot in it; let go, no frame moves a card anywhere but
//   towards its place; the new order is drawn, and still there after a reload (the bridge saved it).
// Also: Escape puts the card back and saves nothing; held still near the lane's foot the list scrolls and the card stays
// under the pointer; the arrow keys and the touch arrows still move a row; reduced motion: the card moves, nothing slides.
// To-do #2494, the whole card as the handle: pressed and pulled on its title, its empty space and its Reply, with a poll's
//   new rows landing mid-drag, and a second card pulled while the first is saved; a finger holds a card, then drags, and a
//   swipe scrolls; a click still opens a card and Reply still replies; a running card stays and says why, and so does a
//   card pulled out of its list; Reply and Ask Claude add no height at any width or text size; and the app's own board
//   (native code answering its calls) drags too.
//   node board/tools/plan-drag.mjs [port=24651] [out dir=plan-drag-shots] [--serve]
// Exit 1 on a failure. --serve: the seeded bridge alone, for a reviewer to walk.
import {spawn, spawnSync} from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import {tmpdir} from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {launch} from "./shots.mjs";
import {seed, seedStories} from "./seed.mjs";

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

const cli = (...a) => { const r = spawnSync(process.execPath, [RUN, ...a, "--port", String(port)], {encoding: "utf8", cwd: tmpdir()}); if (r.status !== 0) throw new Error(a[0] + ": " + r.stderr + r.stdout); return r.stdout; };
// a Plan as full as a real one (to-do #2494): five workers running, so the cards that move start under them; ready and
// waiting to-dos, over thirty stories, long titles, every section
function fullPlan() {
  for (const [i, label] of ["Redraw the title pictures for the second chapter (Fable)", "Export every track as its own file in one zip (Opus)", "Finish the unsaved review fixes (Opus)", "Market study: who practises with an app, and what they pay for (Fable)"].entries()) cli("--agent-start", "run" + i, "--label", label, "--model", "opus", "--brief", label + ".");
  const long = "Rebuild the way the song list remembers its place after an update, so that nobody has to look for the same song twice in a row";
  for (const [title, about] of [["Fix the flaky sync test", ""], ["Tidy the log lines", "Why: the sync log prints the same line four times a second, so the one that matters scrolls away before anyone can read it."], [long, ""], ["Update the setup guide", ""], ["Drop the old export button", ""], ["Check the store pictures", ""]]) cli("--todo-add", title, "--kind", "for-claude", ...(about ? ["--detail", about] : ["--no-detail"]));
  for (let i = 1; i <= 16; i++) cli("--todo-add", i % 5 === 0 ? long + ", part " + i : "Waiting job " + i, "--kind", "for-claude", "--waits-on", "agent:run" + (i % 4), "--no-detail");
  const page = seedStories(), one = page.stories[0];
  for (let i = 1; i <= 28; i++) page.stories.push({...one, ref: "acme/app#" + (200 + i), url: "https://github.com/acme/app/issues/" + (200 + i), title: i % 4 === 0 ? long + " (" + i + ")" : "Story number " + i, rank: 10 + i, blocks: [], blockedBy: i % 3 === 0 ? [{ref: "acme/app#12", open: true, title: one.title}] : []});
  const f = path.join(dir, "stories.json"); fs.writeFileSync(f, JSON.stringify(page)); cli("--stories-sync-file", f);
}

const fails = [];
const check = (ok, what, seen) => { console.log((ok ? "ok   " : "FAIL ") + what + (ok || seen === undefined ? "" : "  " + JSON.stringify(seen))); if (!ok) fails.push(what); };
const near = (a, b, d = 2) => Math.abs(a - b) <= d;

async function main() {
  child = await startBridge();
  seed(port);
  fullPlan();
  const url = `http://127.0.0.1:${port}/board/#/plan`;
  if (process.argv.includes("--serve")) { console.log(`board: ${url}`); await new Promise(() => {}); }
  fs.mkdirSync(out, {recursive: true});
  const b = await launch();
  // the real window must be taller than any phone drawn in it: below its own foot Chrome gives a touch to the scroll before
  // the page can answer, so a held card was let go (to-do #2494: a bare page did the same)
  await b.send("Browser.setWindowBounds", {windowId: (await b.send("Browser.getWindowForTarget")).windowId, bounds: {width: 1500, height: 1100}});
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
    // the Plan alone, as tall as the window (in a short lane the list scrolls under a held card, tested by itself below)
    for (let i = 0; i < 6 && w > 680; i++) { if (!await ev(`(() => { const x = [...document.querySelectorAll(".pane:not(.p-plan) .lane-head button")].find(q => q.getClientRects().length && q.textContent.trim() === "×"); if (x) x.click(); return !!x; })()`)) break; await sleep(150); }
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
        check(await ev(`document.querySelector(".plan-drag-${list} .plan-drag-row").dataset.cardPress === "on"`), `${name}: the grip shows it is pressed before anything moves`);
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
    // to-do #2494: the whole card, with a mouse
    const at = (list, i, part) => ev(`(() => { const r = document.querySelectorAll(".plan-drag-${list} .plan-drag-row")[${i}], c = r.querySelector(".plan-card").getBoundingClientRect(), t = r.querySelector("${part === "empty" ? ".plan-state" : part}").getBoundingClientRect(); return ${part === "empty"} ? {x: c.right - 70, y: t.top + t.height / 2} : {x: t.left + Math.min(12, t.width / 2), y: t.top + Math.min(10, t.height / 2)}; })()`);
    const still = () => waitFor(`!document.querySelector("[data-card-drag]") && !document.querySelector('.plan-grip[aria-disabled="true"]')`, 8000);
    const chip = `(document.querySelector(".about-text") || {}).textContent || ""`, page = `!!document.querySelector(".plan-story")`;
    const one = r => Math.round(r[1].y + r[1].h / 2 - r[0].y - r[0].h) + 10; // px down that put the first card in the second's place
    const swapped = (was, now) => now[0] === was[1] && now[1] === was[0];
    for (const w of [1400, 1100]) {
      const P = pointer(false), tag = w + " mouse";
      for (const [list, part] of [["todo", ".title"], ["todo", "empty"], ["todo", ".row-reply"], ["latertodo", ".title"], ["stories", ".title"]]) {
        await open(w, 900, false); await show(list); await sleep(200);
        const was = await order(list), r = (await look(list)).rows, p = await at(list, 0, part), hash = await ev("location.hash");
        await P.down(p); await slide(P, p, one(r)); await sleep(150);
        check((await look(list)).rows[0].mark === "held", `${tag}, ${list}: pulled by its ${part}, the card is held`);
        if (part === ".title") await shot(`${w}-${list}-by-title`);
        await P.up({x: p.x, y: p.y + one(r)}); await still(); await sleep(200);
        check(swapped(was, await order(list)), `${tag}, ${list}: pulled by its ${part}, it moved`, {was: was.slice(0, 3), now: (await order(list)).slice(0, 3)});
        check(await ev("location.hash") === hash && !await ev(page) && await ev(chip) === "", `${tag}, ${list}: the drop by its ${part} is no click`);
      }
      // new rows land while a card is held, for longer than two polls
      { await open(w, 900, false); await show("todo"); await sleep(200);
        const was = await order("todo"), r = (await look("todo")).rows, p = await at("todo", 0, ".title"), far = one(r);
        await P.down(p); await slide(P, p, 30); cli("--todo-add", "Came in while a card was held at " + w, "--kind", "for-claude", "--no-detail"); cli("--agent-status", "run0", "a new line at " + w); await sleep(7000);
        check((await look("todo")).rows[0].mark === "held", `${tag}: held through a refresh`);
        await P.move({x: p.x, y: p.y + far}); await sleep(100); await P.up({x: p.x, y: p.y + far}); await still(); await sleep(200);
        const now = await order("todo"); check(now.indexOf(was[1]) < now.indexOf(was[0]) && now.length === was.length + 1, `${tag}: it moved, and the new row is there`, {was, now}); }
      // a second card pulled at once after the first
      { const was = await order("todo"), r = (await look("todo")).rows, far = one(r), p = await at("todo", 0, ".title");
        await P.down(p); await slide(P, p, far, 6); await P.up({x: p.x, y: p.y + far}); const q = await at("todo", 2, ".title"); await P.down(q); await P.move({x: q.x, y: q.y + 8}); await sleep(1500);
        check((await look("todo")).rows.some(x => x.mark === "held"), `${tag}: a card pulled while the last move is saved is held too`);
        for (const type of ["keyDown", "keyUp"]) await b.send("Input.dispatchKeyEvent", {type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27}); await P.up({x: q.x, y: q.y + 8}); await sleep(400);
        check(!await ev(page) && swapped(was, await order("todo")), `${tag}: the first one moved, the second went back`); }
      // what cannot move, and a card pulled out of its list
      { await open(w, 900, false); await ev(`(document.querySelector(".plan-stay-row").scrollIntoView({block: "center"}), true)`); await sleep(200);
        const run = await ev(`(() => { const t = document.querySelector(".plan-stay-row .title").getBoundingClientRect(); return {x: t.left + 8, y: t.top + 8, cursor: getComputedStyle(document.querySelector(".plan-stay-row .plan-open")).cursor, grip: !!document.querySelector(".plan-stay-row .plan-grip"), moving: getComputedStyle(document.querySelector("[data-drag-list] .plan-open")).cursor}; })()`);
        check(run.cursor !== "grab" && !run.grip && run.moving === "grab", `${tag}: a running card has no grab cursor and no grip; one that moves has`, run);
        await P.down(run); await slide(P, run, 60); await sleep(100); await shot(`${w}-running-pulled`);
        check(/^Running now, so it keeps its place/.test(await ev(`(document.querySelector(".plan-stay") || {}).textContent || ""`)), `${tag}: a running card pulled says why it stays`);
        await P.up({x: run.x, y: run.y + 60}); await sleep(200);
        check(await ev(`!!document.querySelector(".pane.p-plan .plan-stay")`), `${tag}: and letting go is no click`);
        check(await waitFor(`!document.querySelector(".plan-stay")`, 8000), `${tag}: the words go by themselves`);
        await show("todo"); await sleep(200); const p = await at("todo", 0, ".title"); await P.down(p); await slide(P, p, -90); await sleep(100); await P.up({x: p.x, y: p.y - 90}); await sleep(500);
        check(await ev(`(document.querySelector(".plan-order-note") || {}).textContent`) === "Not moved: what is running now stays first.", `${tag}: pulled above the running ones, it goes back and says why`); }
      // a click is a click, 2 px of tremble and all
      { await show("stories"); await sleep(200); const p = await at("stories", 0, ".title"); await P.down(p); await P.move({x: p.x + 1, y: p.y + 2}); await P.up({x: p.x + 1, y: p.y + 2});
        check(await waitFor(page, 3000), `${tag}: a click on a card opens it`);
        await ev(`(document.getElementById("plan-back").click(), true)`); await sleep(300); const q0 = await at("stories", 0, ".title"); check(near(q0.y, p.y, 3), `${tag}: Back returns to the same place in the list`, {p, q0});
        await open(w, 900, false); await show("todo"); await sleep(200); const q = await ev(`(() => { const t = document.querySelector(".plan-drag-todo .row-reply").getBoundingClientRect(); return {x: t.left + t.width / 2, y: t.top + t.height / 2}; })()`); await P.down(q); await P.up(q);
        check(await waitFor(`/to-do #/i.test(${chip})`, 3000), `${tag}: Reply still replies to its card`, await ev(chip)); }
    }
    // Reply and Ask Claude add no height: each card as drawn, then with its button away
    for (const [w, touch] of [[1400, false], [1100, false], [390, true], [320, true]]) for (const ts of [1, 2]) {
      await open(w, 900, touch); await ev(`(document.documentElement.style.setProperty("--ts", "${ts}"), true)`); await sleep(200);
      const line = 22 * ts, m = await ev(`(() => { const cards = [...document.querySelectorAll(".pane.p-plan .plan-card")].filter(c => c.querySelector(".plan-act-btn")), h = () => cards.map(c => c.getBoundingClientRect().height);
        const own = cards.filter(c => { const a = c.querySelector(".plan-act-btn").getBoundingClientRect(), f = c.querySelector(".plan-facts").getBoundingClientRect(); return a.top + a.height / 2 > f.bottom || a.right > c.getBoundingClientRect().right + 1; }).length, tap = Math.min(...cards.map(c => { const a = c.querySelector(".plan-act-btn").getBoundingClientRect(); return Math.min(a.width, a.height); }));
        const a = h(); for (const c of cards) c.querySelector(".plan-act-btn").style.display = "none";
        const z = h(); return {n: cards.length, own, tap, first: a[0], most: Math.max(...a.map((x, i) => x - z[i])), grown: cards.filter((c, i) => a[i] - z[i] > 1 && c.querySelector(".row-reply")).length}; })()`);
      // (a card too narrow for its own state words wraps them a line sooner, at 200% and for the longest state at 320 px;
      // the button is never on a line alone)
      check(m.n > 40 && m.own === 0 && m.most <= line + 4 && (ts > 1 || m.grown === 0 || (w === 320 && m.grown <= m.n / 10)) && (!touch || m.tap >= 44), `${w}${touch ? " touch" : " mouse"}, text ${ts * 100}%: Reply shares a line${ts > 1 ? "" : " and adds no height"} (${m.n} cards, the first ${m.first} px)`, m);
    }
    // a finger: hold, then drag; a swipe scrolls; a tap opens
    { const P = pointer(true), tag = "390 touch", top = `document.querySelector(".plan-drag-todo").getBoundingClientRect().top`;
      await open(390, 844, true); await show("todo"); await sleep(300);
      const was = await order("todo"), r = (await look("todo")).rows, p = await at("todo", 0, ".title"), far = one(r);
      await P.down(p); await sleep(550); check((await look("todo")).rows[0].mark === "held", `${tag}: a finger resting on a card lifts it`);
      await slide(P, p, far); await sleep(150); await shot("390-held-by-title"); await P.up({x: p.x, y: p.y + far}); await still(); await sleep(300);
      check(swapped(was, await order("todo")) && !await ev(page), `${tag}: held and dragged, it moved`, (await order("todo")).slice(0, 3));
      const t0 = await ev(top), q = await at("todo", 2, ".title"), o = await order("todo"); await P.down(q); await slide(P, q, -200, 10); const mark = (await look("todo")).rows.some(x => x.mark); await P.up({x: q.x, y: q.y - 200}); await sleep(600);
      check(!mark && await ev(top) < t0 - 60 && JSON.stringify(await order("todo")) === JSON.stringify(o), `${tag}: a swipe on a card scrolls`, {mark, t0, t1: await ev(top)});
      await show("stories"); await sleep(400); const s1 = await at("stories", 0, ".title"); await P.down(s1); await P.up(s1); check(await waitFor(page, 3000), `${tag}: a tap opens a card`); }
    // the app's own board: native code answers its calls (here a stand-in, with this page's key)
    { const key = /name="board-key" content="([^"]*)"/.exec(await new Promise((ok, bad) => http.get(`http://127.0.0.1:${port}/board/`, r => { let t = ""; r.on("data", d => { t += d; }); r.on("end", () => ok(t)); }).on("error", bad)))[1]; // (the bridge gives fetch() no key)
      const id = (await b.send("Page.addScriptToEvaluateOnNewDocument", {source: `const app = {bridge: {postMessage: async m => { window.__native = (window.__native || 0) + 1; if (m.method === "POST") window.__posts = (window.__posts || 0) + 1; const r = await fetch(m.path, {method: m.method, headers: {"x-board-key": "${key}", ...(m.bodyType ? {"content-type": m.bodyType} : {})}, body: m.body === null ? undefined : m.body}); return {status: r.status, type: r.headers.get("content-type") || "", body: await r.text(), base64: false}; }}}; Object.defineProperty(globalThis, "nrLink", {get: () => app, set() {}});`})).identifier; // (Link.js sets its own)
      const P = pointer(true), tag = "the app's board, 820 touch";
      check(await open(820, 1180, true), `${tag}: the Plan has rows with grips`); await show("todo"); await sleep(300);
      const was = await order("todo"), r = (await look("todo")).rows, p = await at("todo", 0, ".title"), far = one(r);
      await P.down(p); await sleep(550); await slide(P, p, far); await sleep(150); await P.up({x: p.x, y: p.y + far}); await still(); await sleep(300);
      check(await ev("window.__posts > 0") && swapped(was, await order("todo")), `${tag}: a card held and dragged moves`, (await order("todo")).slice(0, 3));
      const o = await order("todo"); await ev(`(document.querySelectorAll(".plan-drag-todo .plan-drag-row")[0].querySelectorAll(".plan-move-btn")[1].click(), true)`); await sleep(1500);
      check(swapped(o, await order("todo")), `${tag}: the arrows move it too`);
      await b.send("Page.removeScriptToEvaluateOnNewDocument", {identifier: id}); }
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
