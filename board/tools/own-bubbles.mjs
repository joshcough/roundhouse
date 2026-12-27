// board/tools/own-bubbles.mjs (story #527): the messages he sent, on the real page: drawn as the message box showed them,
// stored and copied as he typed them. Starts a THROWAWAY bridge (its own port and temp state; never 8787 or 8788) with
// made-up messages; headless Chrome at 390 px touch and 1024 px, the box's setting on and off.
//   node board/tools/own-bubbles.mjs [port=24671] [out dir=own-bubbles-shots] [--serve]
// Exit 1 on a failure. --serve: the bridge alone, for a reviewer. PLAYWRIGHT_CORE=<folder of playwright-core>: copying is
// tried in WebKit too, the engine of the iPad's and iPhone's app.
import {spawn} from "node:child_process";
import fs from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";
import {launch} from "./shots.mjs";

const args = process.argv.slice(2).filter(a => !a.startsWith("--"));
const port = +(args[0] || 24671), out = path.resolve(args[1] || "own-bubbles-shots");
if (port === 8787 || port === 8788) { console.error("own-bubbles.mjs never runs on a live bridge's port"); process.exit(1); }
const RUN = fileURLToPath(new URL("../../tests/helpers/run-bridge.mjs", import.meta.url));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const dir = fs.mkdtempSync(path.join(tmpdir(), "nr-ownb-"));
const child = spawn(process.execPath, [RUN, "--no-claude", "--web", "none", "--port", String(port), "--jobs-dir", path.join(dir, "jobs")], {env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9"}, stdio: ["ignore", "pipe", "pipe"]});
process.on("exit", () => { try { child.kill("SIGKILL"); } catch {} try { fs.rmSync(dir, {recursive: true, force: true, maxRetries: 5}); } catch {} });
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => process.exit(0));
await new Promise((ok, bad) => { let said = ""; const on = d => { said += d; if (/jobs:/.test(said)) ok(); }; child.stdout.on("data", on); child.stderr.on("data", on); setTimeout(() => bad(new Error("no bridge: " + said.slice(-300))), 30000).unref(); });

const F = "```";
export const TEXTS = [
  "Make the title **bold**, the note *soft*, and run `npm test` first.",
  "For Saturday:\n- milk\n- **eggs**, the big box from the shop at the corner of the street\n  - brown ones\n- bread\n\nThanks!",
  "Then:\n1. open the page\n2. press *Save*\n10) go home",
  `This one fails:\n${F}js\nfunction add(a, b) {\n  return a * b;   // **wrong**\n\n}\n${F}\nCan you look?`,
  `${F}\nnpm test\n${F}`,
  `Look:\n${F}js\n${Array.from({length: 9}, (_, i) => `  line${i}();  // step ${i} *x* **y**${i % 4 ? "" : ", and more words, enough to wrap it"}`).join("\n")}\n${F}`,
  "Rename my_file_name.txt, 2 * 3 * 4 is 24, and look in src/*.js and lib/*.js",
  "A lone dash:\n- \nand 1. in a line",
  "$ npm test\n  PASS  one.test.mjs     (12 ms)\n  FAIL  two.test.mjs     **a**\n\n        expected   `b`\n- done",
  "See https://example.com/a*b*c and **github.com/a/b** <b>not html</b> <img src=x onerror=\"window.ran = 1\">",
  `Words\n\n${F}\na\n\n${F}\n\n- one\n- two\n\n\nend`,
];
for (const text of TEXTS) { const r = await fetch(`http://127.0.0.1:${port}/v1/terminal`, {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify({text})}); if (!r.ok) throw new Error("send: " + r.status + " " + await r.text()); }
const url = `http://127.0.0.1:${port}/board/`;
if (process.argv.includes("--serve")) { console.log("board: " + url); await new Promise(() => {}); }

fs.mkdirSync(out, {recursive: true});
const J = JSON.stringify, fails = [];
const same = (got, want, what) => { const ok = J(got) === J(want); console.log((ok ? "ok   " : "FAIL ") + what + (ok ? "" : ": " + J({got, want}))); if (!ok) fails.push(what); };
const b = await launch(), js = async e => JSON.parse(await b.evalJs(`JSON.stringify(${e}) ?? "null"`));
const until = async e => { for (let i = 0; i < 200; i++, await sleep(50)) if (await b.evalJs(`!!(${e})`).catch(() => false)) return; throw new Error("never: " + e); };
const png = async name => { const s = await b.send("Page.captureScreenshot", {format: "png"}); fs.writeFileSync(path.join(out, name + ".png"), Buffer.from(s.data, "base64")); };
// what a copy of each bubble's words puts on the clipboard (the selection's own text, which is what the browser copies)
const COPIES = `[...document.querySelectorAll(".bubble.mine:not(.pending) .text")].map(e => { const s = getSelection(); s.selectAllChildren(e); const t = s.toString(); s.removeAllRanges(); return t; })`;
const SEEN = `[...document.querySelectorAll(".bubble.mine:not(.pending) .text")].map(e => [...e.querySelectorAll("strong, em, code, [role=listitem], a, img, b")].map(x => (x.localName === "div" ? x.className : x.localName) + ":" + (() => { const c = x.cloneNode(true); c.querySelectorAll(".mk").forEach(m => m.remove()); return c.textContent.trim(); })()))`;
const UNDER = `[...document.querySelectorAll(".own .md-code")].flatMap(c => { const k = c.querySelector(".copy-btn").getBoundingClientRect(), r = document.createRange(); r.selectNodeContents(c.querySelector("code")); return [...r.getClientRects()].filter(q => q.width && q.right > k.left && q.top < k.bottom && q.bottom > k.top); }).length`;
for (const [w, h, touch, box] of [[390, 844, true, true], [1024, 768, true, true], [1024, 768, false, false]]) {
  const at = `${w} px, the box ${box ? "on" : "off"}`;
  await b.send("Emulation.setDeviceMetricsOverride", {width: w, height: h, deviceScaleFactor: 2, mobile: touch});
  await b.send("Emulation.setTouchEmulationEnabled", {enabled: touch, maxTouchPoints: touch ? 5 : 1});
  await b.send("Page.navigate", {url}); await until(`document.getElementById("composer")`);
  await b.evalJs(`localStorage.setItem("board.chat", "1"); localStorage.setItem("board.richBox", "${box ? "on" : "off"}")`);
  await b.send("Page.navigate", {url: url + "?" + w + box}); await until(`document.querySelectorAll(".bubble.mine .text").length === ${TEXTS.length}`); await sleep(500);
  same(await js(`document.getElementById("composer").localName`), box ? "message-box" : "textarea", `${at}: that box`);
  same(await js(COPIES), TEXTS, `${at}: every message copies as it was typed`);
  same(await js(SEEN), [
    ["strong:bold", "em:soft", "code:npm test"], ["bullet:milk", "bullet:eggs, the big box from the shop at the corner of the street", "strong:eggs", "bullet:brown ones", "bullet:bread"],
    ["number:1. open the page", "number:2. press Save", "em:Save", "number:10) go home"], ["code:function add(a, b) {\n  return a * b;   // **wrong**\n\n}"], ["code:npm test"], ["code:" + TEXTS[5].split("\n").slice(2, -1).join("\n").trim()], [], [], [],
    ["a:https://example.com/a*b*c", "strong:github.com/a/b", "a:github.com/a/b"], ["code:a", "bullet:one", "bullet:two"],
  ], `${at}: the looks`);
  same(await js(UNDER), 0, `${at}: no letter of code under its Copy button`);
  same(await js(`[window.ran ?? null, document.documentElement.scrollWidth <= innerWidth]`), [null, true], `${at}: nothing in a message is run, nothing is wider than the page`);
  await b.send("Emulation.setDeviceMetricsOverride", {width: w, height: 2100, deviceScaleFactor: 1.5, mobile: touch}); await sleep(500); await png(`${w}-${box ? "on" : "off"}`); // all of it in one picture
}
await b.close();

const pw = process.env.PLAYWRIGHT_CORE && await import(pathToFileURL(path.join(process.env.PLAYWRIGHT_CORE, "index.mjs")).href);
const wk = pw && await pw.webkit.launch({headless: true}).catch(e => { console.log(String(e.message).split("\n")[0]); return null; });
if (wk) {
  const p = await wk.newPage({viewport: {width: 390, height: 844}, hasTouch: true});
  await p.goto(url); await p.evaluate(`localStorage.setItem("board.chat", "1")`); await p.reload(); await p.waitForFunction(n => document.querySelectorAll(".bubble.mine .text").length === n, TEXTS.length);
  same((await p.evaluate(COPIES)).map(t => t.trimEnd()), TEXTS, "WebKit: every message copies as it was typed");
  await p.screenshot({path: path.join(out, "webkit.png")});
  await wk.close();
} else console.log("WebKit: not tried (no PLAYWRIGHT_CORE)");
console.log(fails.length ? `${fails.length} FAILED` : "all ok");
process.exit(fails.length ? 1 : 0);
