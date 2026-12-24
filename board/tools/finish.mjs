// board/tools/finish.mjs (to-do #2475): finishing a to-do on the real page. A card he finishes with his own tick must
// never go from under the pointer: it stays where it is, drawn finished, with an Undo, until he has moved on.
// Starts a THROWAWAY bridge (its own port and temp state; never 8787 or 8788), seeds made-up to-dos and walks them in
// headless Chrome at 1440 px with a mouse and 390 px touch:
//   the last step's tick leaves the card under the pointer, in its place, with a line saying where it goes and an Undo;
//   it stays while the pointer is on the list, and leaves about 5 s after the pointer has left the list (touch: after
//   the last tick), a toast with Undo in its place; the row is then on Done;
//   the card's Undo opens the row again (its last step un-ticked) and it stays in Needs you;
//   the row's own checkbox does the same as the last step.
//   node board/tools/finish.mjs [port=24651] [out dir=finish-shots] [--serve] [--repro]
// Exit 1 on a failure. --serve: the seeded bridge alone, for a reviewer to walk. --repro: no checks, only what happens
// at the last tick (a picture before and after, and what is under the pointer), for a build without the fix.
import {spawn, spawnSync} from "node:child_process";
import fs from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {launch} from "./shots.mjs";

const args = process.argv.slice(2).filter(a => !a.startsWith("--"));
const port = +(args[0] || 24651);
const out = path.resolve(args[1] || "finish-shots");
const repro = process.argv.includes("--repro");
if (port === 8787 || port === 8788) { console.error("finish.mjs never runs on a live bridge's port"); process.exit(1); }
const RUN = fileURLToPath(new URL("../../tests/helpers/run-bridge.mjs", import.meta.url));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const dir = fs.mkdtempSync(path.join(tmpdir(), "nr-finish-"));
let child = null;
process.on("exit", () => { try { if (child && child.exitCode === null) child.kill("SIGKILL"); } catch {} try { fs.rmSync(dir, {recursive: true, force: true}); } catch {} });

function startBridge() {
  return new Promise((ok, bad) => {
    const c = spawn(process.execPath, [RUN, "--no-claude", "--web", "none", "--port", String(port), "--jobs-dir", path.join(dir, "jobs")], {env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9"}, stdio: ["ignore", "pipe", "pipe"]});
    let text = ""; const t = setTimeout(() => bad(new Error("bridge did not start: " + text.slice(-400))), 15000);
    const on = d => { text += d; if (/jobs:/.test(text)) { clearTimeout(t); ok(c); } };
    c.stdout.on("data", on); c.stderr.on("data", on);
    c.on("exit", code => { clearTimeout(t); if (!/jobs:/.test(text)) bad(new Error("bridge exited " + code + ": " + text.slice(-400))); });
  });
}
const cli = (...a) => { const r = spawnSync(process.execPath, [RUN, ...a, "--port", String(port)], {encoding: "utf8", cwd: tmpdir()}); if (r.status !== 0) throw new Error(a.join(" ") + ": " + r.stderr + r.stdout); return r.stdout; };
// a made-up for-you to-do with its steps; answers its number
const add = (title, why, ...steps) => +((cli("--todo-add", title, "--kind", "for-you", "--why", why, ...steps.flatMap(s => ["--step", s])).match(/#(\d+)/) || [])[1] || 0);

const fails = [];
const check = (ok, what, got) => { console.log((ok ? "ok   " : "FAIL ") + what + (ok || got === undefined ? "" : ": " + JSON.stringify(got))); if (!ok) fails.push(what); };

async function main() {
  child = await startBridge();
  cli("--say", "The practice room is free on Thursday. Three small things are on your list.", "--app", "chat");
  const ids = {};
  add("Water the studio plants", "they droop by Friday.", "Fill the can", "Water the fern and the fig");
  for (const k of ["wide", "undo", "box", "phone", "phoneUndo"]) {
    if (k === "box") ids[k] = add("Return the borrowed amp", "the shop wants it back this week.", "Drop it at the shop");
    else ids[k] = add({wide: "Renew the practice room booking", undo: "Order new guitar strings", phone: "Send the set list to the band", phoneUndo: "Tune the upright piano"}[k], "the band plays on Thursday.", "Open the booking page", "Pick the Thursday slot", "Pay the deposit");
    add({wide: "Label the cable box", undo: "Empty the recycling", box: "Find the capo", phone: "Charge the tuner", phoneUndo: "Dust the amp"}[k], "it has waited a week.", "Do it");
  }
  const url = `http://127.0.0.1:${port}/board/#/todos`;
  if (process.argv.includes("--serve")) { console.log(`board: ${url}  (rows ${JSON.stringify(ids)})`); await new Promise(() => {}); }
  fs.mkdirSync(out, {recursive: true});
  const b = await launch();
  const ev = s => b.evalJs(s);
  const shot = async name => { const s = await b.send("Page.captureScreenshot", {format: "png"}); const f = path.join(out, name + ".png"); fs.writeFileSync(f, Buffer.from(s.data, "base64")); console.log("     " + f); };
  const waitFor = async (expr, ms = 15000) => { for (let i = 0; i < ms / 100; i++) { if (await ev(expr).catch(() => false)) return true; await sleep(100); } return false; };
  const q = id => `document.querySelector('[data-testid="${id}"]')`;
  const rect = id => ev(`(() => { const e = ${q(id)}; if (!e) return null; e.scrollIntoView({block: "nearest"}); const r = e.getBoundingClientRect(); return {top: Math.round(r.top), h: Math.round(r.height), cx: Math.round(r.left + r.width / 2), cy: Math.round(r.top + r.height / 2)}; })()`);
  let touch = false, at = {x: 0, y: 0};
  const move = async (x, y) => { at = {x, y}; if (!touch) await b.send("Input.dispatchMouseEvent", {type: "mouseMoved", x, y}); };
  // a real press on a control, by its test id: the pointer moves there and stays there
  const press = async id => {
    const r = await rect(id); if (!r) throw new Error("not on the page: " + id);
    await move(r.cx, r.cy);
    if (touch) { await b.send("Input.dispatchTouchEvent", {type: "touchStart", touchPoints: [{x: r.cx, y: r.cy}]}); await sleep(40); await b.send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []}); }
    else for (const type of ["mousePressed", "mouseReleased"]) await b.send("Input.dispatchMouseEvent", {type, x: r.cx, y: r.cy, button: "left", clickCount: 1});
  };
  // the row under the pointer (its number), or what is there instead
  const under = () => ev(`(() => { const e = document.elementFromPoint(${at.x}, ${at.y}); const r = e && e.closest(".row.todo"); return r ? r.dataset.testid.replace("ai.todos.row.", "#") : e ? (e.closest("[data-testid]") || e).dataset.testid || e.className || e.tagName : "nothing"; })()`);
  const stepDone = (id, n) => waitFor(`(e => e && e.getAttribute("aria-checked") === "true" && !e.disabled)(${q(`ai.todos.steptick.${id}.${n}`)})`, 6000);
  const open = async (width, height, isTouch) => {
    touch = isTouch;
    await b.send("Emulation.setDeviceMetricsOverride", {width, height, deviceScaleFactor: 2, mobile: isTouch});
    await b.send("Emulation.setTouchEmulationEnabled", {enabled: isTouch, maxTouchPoints: isTouch ? 5 : 1});
    await b.send("Emulation.setEmulatedMedia", {features: isTouch ? [{name: "pointer", value: "coarse"}, {name: "hover", value: "none"}] : [{name: "pointer", value: "fine"}, {name: "hover", value: "hover"}]});
    await b.send("Page.navigate", {url: "about:blank"});
    await b.send("Page.navigate", {url}); await sleep(600);
    await ev(`(() => { localStorage.clear(); localStorage.setItem("board.chat", "1"); })()`);
    await b.send("Page.reload", {ignoreCache: true});
    await waitFor(`!!document.querySelector(".tabs")`); await sleep(2500);
    if (isTouch) { await ev(`(() => { const t = [...document.querySelectorAll(".tabs .tab")].find(x => x.textContent.trim().startsWith("To do")); if (t) t.click(); })()`); await sleep(600); }
    await ev(`${q("ai.todos.tab.open")}.click()`); await sleep(400);
  };
  const row = id => `ai.todos.row.${id}`;
  const here = id => ev(`!!${q(row(id))}`);
  // open a row and tick its first two steps; the pointer ends on the last step's box (not pressed)
  const toLastStep = async id => {
    await press(`ai.todos.open.${id}`); await sleep(500);
    for (const n of [1, 2]) { await press(`ai.todos.steptick.${id}.${n}`); await stepDone(id, n); }
    await sleep(1200); // the poll after a tick has drawn
    const r = await rect(`ai.todos.steptick.${id}.3`); await move(r.cx, r.cy); await sleep(200);
    return (await rect(row(id))).top;
  };
  try {
    for (const [tag, w, h, isTouch, a, u] of [["wide", 1440, 900, false, ids.wide, ids.undo], ["phone", 390, 844, true, ids.phone, ids.phoneUndo]]) {
      await open(w, h, isTouch);
      const top0 = await toLastStep(a);
      await shot(`${tag}-1-before-last-tick`);
      await press(`ai.todos.steptick.${a}.3`);
      await sleep(2500); // the bridge's answer and the poll after it
      const after = {here: await here(a), top: ((await rect(row(a))) || {}).top, under: await under(), line: await ev(`(${q(`ai.todos.finished.${a}`)} || {}).textContent || ""`), undo: await ev(`!!${q(`ai.todos.finished.undo.${a}`)}`)};
      await shot(`${tag}-2-after-last-tick`);
      if (repro) { console.log(`${tag}: after the last tick: the card is ${after.here ? "still in the list" : "gone from the list"}; under the pointer: ${after.under}; a toast: ${JSON.stringify(await ev(`(document.querySelector(".toast") || {}).textContent || ""`))}`); continue; }
      check(after.here && Math.abs(after.top - top0) <= 2 && after.under === "#" + a, `${tag}: after the last tick the card is where it was, under the pointer`, {top0, ...after});
      check(await ev(`(e => e && (e.closest("[data-testid]") || {dataset: {}}).dataset.testid)(document.elementFromPoint(${at.x}, ${at.y}))`) === `ai.todos.steptick.${a}.3`, `${tag}: the box he pressed is still under the pointer (nothing in the card moved)`);
      check(/^Done\./.test(after.line) && /moves to Done/.test(after.line) && after.undo, `${tag}: the card says it is done and where it goes, with an Undo`, after);
      check(await ev(`${q(`ai.todos.steptick.${a}.3`)}.getAttribute("aria-checked")`) === "true", `${tag}: the last step shows its tick`);
      check(!(await ev(`!!${q("board.undo")}`)), `${tag}: no second Undo in a toast while the card is there`);
      if (!isTouch) {
        await sleep(7000);
        check(await here(a) && await under() === "#" + a, `${tag}: 7 s later, the pointer still on it: the card is still there`, await under());
        const nb = await ev(`(() => { const r = ${q(row(a))}.nextElementSibling; return r && r.dataset.testid; })()`);
        if (nb) { const r = await rect(nb); await move(r.cx, r.cy); await sleep(7000); check(await here(a), `${tag}: 7 s on the next row (still on the list): nothing has moved under the pointer`, await under()); }
        await move(w - 30, 12); // off the list: the header
      }
      if (isTouch) { // a finger has no hover: each touch on the list keeps the card
        await ev(`${q(`ai.todos.finished.${a}`)}.scrollIntoView({block: "nearest"})`); await sleep(300);
        for (let i = 0; i < 4; i++) { const r = await rect(`ai.todos.why.${a}`); await b.send("Input.dispatchTouchEvent", {type: "touchStart", touchPoints: [{x: r.cx, y: r.cy}]}); await sleep(40); await b.send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []}); await sleep(2000); }
        check(await here(a), `${tag}: 8 s of touching the finished card: it is still there`);
        await sleep(1500);
      } else await sleep(3000);
      check(await here(a), `${tag}: 3 s after ${isTouch ? "the last tick" : "the pointer left the list"} the card is still there`);
      const gone = await waitFor(`!${q(row(a))}`, 7000);
      check(gone, `${tag}: within 10 s it has left Needs you`);
      await sleep(300);
      const toast = await ev(`(${q("board.undo")} || {}).textContent || ""`);
      check(/Renew the practice|Send the set list/.test(toast) && /Undo/.test(toast), `${tag}: a toast with Undo takes its place`, toast);
      await shot(`${tag}-3-moved-on`);
      await ev(`${q("ai.todos.tab.done")}.click()`); await sleep(500);
      check(await here(a), `${tag}: the row is on Done`);
      await ev(`${q("ai.todos.tab.open")}.click()`); await sleep(500);
      // Undo on the card
      await toLastStep(u);
      await press(`ai.todos.steptick.${u}.3`); await sleep(2500);
      check(await ev(`!!${q(`ai.todos.finished.undo.${u}`)}`), `${tag}: the second card is finished, its Undo on it`);
      await shot(`${tag}-4-undo-on-the-card`);
      await press(`ai.todos.finished.undo.${u}`);
      const reopened = await waitFor(`(e => e && e.getAttribute("aria-checked") === "false" && !e.disabled)(${q(`ai.todos.steptick.${u}.3`)}) && !${q(`ai.todos.finished.${u}`)}`, 6000);
      check(reopened && !(await ev(`${q(row(u))}.classList.contains("done")`)), `${tag}: Undo opens the row again, its last step un-ticked`);
      if (!isTouch) await move(w - 30, 12);
      await sleep(8000);
      check(await here(u) && await ev(`${q(`ai.todos.steptick.${u}.2`)}.getAttribute("aria-checked")`) === "true", `${tag}: 8 s later it is still in Needs you, steps 1 and 2 still ticked`);
      await shot(`${tag}-5-undone`);
      if (!isTouch) {
        // the row's own checkbox
        const r0 = await rect(row(ids.box));
        await press(`ai.todos.done.${ids.box}`); await sleep(2500);
        const r1 = await rect(row(ids.box));
        check(await here(ids.box) && Math.abs(r1.top - r0.top) <= 2 && r1.h === r0.h && await under() === "#" + ids.box, `${tag}: the row's own checkbox on a closed row: the card stays under the pointer, as tall as it was`, {r0, r1, under: await under()});
        check(/Return the borrowed amp/.test(await ev(`(${q("board.undo")} || {}).textContent || ""`)) && !(await ev(`!!${q(`ai.todos.finished.${ids.box}`)}`)), `${tag}: a closed row's Undo is the toast's`);
        await shot(`${tag}-6-own-checkbox`);
        await ev(`${q("ai.todos.tab.done")}.click()`); await sleep(500);
        await ev(`${q("ai.todos.tab.open")}.click()`); await sleep(500);
        check(!(await here(ids.box)), `${tag}: another tab and back: the finished card has gone to Done`);
      }
    }
  } finally { await b.close(); }
  if (!repro) console.log(fails.length ? `${fails.length} failed` : "all passed");
  process.exit(fails.length ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
