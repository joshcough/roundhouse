// board/tools/message-box-webkit.mjs (#527 AC5): the message box in WebKit, the engine of the iPad's and iPhone's app, as a
// touch keyboard edits it. A page cannot make the system's keyboard correct a word or dictate, so this plays the edits it
// makes: the events WebKit sends, and where the page lets them through, the change of the page itself. The same strokes run
// with the system's own keyboard in app/App/UITests/MessageBoxUITests.swift. Needs Playwright and its WebKit, which this
// repo does not install: PLAYWRIGHT_CORE=<folder of playwright-core>; without them it says so and exits 0.
//   PLAYWRIGHT_CORE=... node board/tools/message-box-webkit.mjs [port=24668]      Exit 1 on a failure.
import {spawn} from "node:child_process";
import fs from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";

const port = +(process.argv[2] || 24668);
if (port === 8787 || port === 8788) { console.error("message-box-webkit.mjs never runs on a live bridge's port"); process.exit(1); }
const pw = await import(process.env.PLAYWRIGHT_CORE ? pathToFileURL(path.join(process.env.PLAYWRIGHT_CORE, "index.mjs")).href : "playwright-core").catch(() => null);
const browser = pw && await pw.webkit.launch({headless: true}).catch(e => { console.log(String(e.message).split("\n")[0]); return null; });
if (!browser) { console.log("message-box-webkit: no Playwright with WebKit here, nothing checked (set PLAYWRIGHT_CORE)"); process.exit(0); }
const dir = fs.mkdtempSync(path.join(tmpdir(), "nr-msgwk-"));
const RUN = fileURLToPath(new URL("../../tests/helpers/run-bridge.mjs", import.meta.url));
const bridge = spawn(process.execPath, [RUN, "--no-claude", "--web", "none", "--port", String(port), "--jobs-dir", path.join(dir, "jobs")], {env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9"}, stdio: ["ignore", "pipe", "pipe"]});
process.on("exit", () => { try { bridge.kill("SIGKILL"); } catch {} try { fs.rmSync(dir, {recursive: true, force: true, maxRetries: 5}); } catch {} });
await new Promise((ok, bad) => { let said = ""; const on = d => { said += d; if (/jobs:/.test(said)) ok(); }; bridge.stdout.on("data", on); bridge.stderr.on("data", on); setTimeout(() => bad(new Error("no bridge: " + said.slice(0, 300))), 20000).unref(); });

const J = JSON.stringify, F = "```", fails = [];
const same = (got, want, what) => { const ok = J(got) === J(want); console.log((ok ? "ok   " : "FAIL ") + what + (ok ? "" : ": " + J({got, want}))); if (!ok) fails.push(what); };

// In the page: the system's edit of [a, b) of the text (offsets of what the box holds; none: at the caret) to `data`.
const system = () => {
  const box = () => document.getElementById("composer");
  const put = r => { const s = getSelection(); s.setBaseAndExtent(r.startContainer, r.startOffset, r.endContainer, r.endOffset); };
  const change = (type, data, r, more = {}) => {
    const dt = type === "insertReplacementText" ? (d => { d.setData("text/plain", data); return d; })(new DataTransfer()) : null;
    const target = new StaticRange({startContainer: r.startContainer, startOffset: r.startOffset, endContainer: r.endContainer, endOffset: r.endOffset});
    const e = new InputEvent("beforeinput", {bubbles: true, cancelable: !more.composing, inputType: type, data: dt ? null : data, dataTransfer: dt, targetRanges: [target], isComposing: !!more.composing});
    if (!box().dispatchEvent(e)) return false;
    r.deleteContents();
    if (data) {
      let {startContainer: n, startOffset: o} = r;
      if (n.nodeType !== 3) { const t = document.createTextNode(""); const br = n.childNodes[o]; if (br && br.localName === "br") br.replaceWith(t); else n.insertBefore(t, br || null); n = t; o = 0; }
      n.insertData(o, data); r.setStart(n, o + data.length); r.collapse(true);
    }
    put(r);
    box().dispatchEvent(new InputEvent("input", {bubbles: true, inputType: type, data}));
    return true;
  };
  const here = (a, b) => { if (a != null) box().setSelectionRange(a, b); return getSelection().getRangeAt(0).cloneRange(); };
  window.sys = {
    // a key, a suggestion, an autocorrect: `a`, `b` the word it takes the place of
    edit: (type, data, a, b) => { const r = here(a, b); return change(type, data, r); },
    // a word of the keyboard's own list, its letters marked until it is chosen
    compose: (steps, last) => {
      box().dispatchEvent(new CompositionEvent("compositionstart", {bubbles: true, data: ""}));
      let r = here(), n = 0;
      for (const s of [...steps, last]) {
        const at = getSelection().getRangeAt(0), x = at.cloneRange();
        x.setStart(at.startContainer, at.startOffset - n);
        box().dispatchEvent(new CompositionEvent("compositionupdate", {bubbles: true, data: s}));
        change(s === last ? "insertFromComposition" : "insertCompositionText", s, x, {composing: true}); n = s.length;
      }
      box().dispatchEvent(new CompositionEvent("compositionend", {bubbles: true, data: last}));
    },
    paste: t => { const d = new DataTransfer(); d.setData("text/plain", t); box().dispatchEvent(new ClipboardEvent("paste", {bubbles: true, cancelable: true, clipboardData: d})); },
  };
};

for (const [name, device] of [["iPad", {viewport: {width: 1376, height: 1032}, hasTouch: true, isMobile: true}], ["iPhone", {viewport: {width: 402, height: 780}, hasTouch: true, isMobile: true}]]) {
  const page = await (await browser.newContext(device)).newPage();
  const errors = []; page.on("pageerror", e => errors.push(e.message)); page.on("console", m => { if (m.type() === "error" && /message-box/.test(m.text())) errors.push(m.text()); });
  await page.addInitScript(() => { if (!localStorage.getItem("board.chat")) { localStorage.setItem("board.chat", "1"); } });
  await page.goto(`http://127.0.0.1:${port}/board/`);
  await page.waitForSelector("#composer", {state: "attached"});
  if (!await page.locator("#composer").isVisible()) await page.locator(".tab-chat").first().tap();
  const is = what => `${name}: ${what}`;
  same(await page.evaluate(() => document.getElementById("composer").localName), "message-box", is("the box that shows formatting, from the start"));
  await page.evaluate(system);
  await page.locator("#composer").tap();
  const val = () => page.evaluate(() => document.getElementById("composer").value), sel = () => page.evaluate(() => document.getElementById("composer").selectionStart);
  const type = t => page.keyboard.type(t), edit = (...a) => page.evaluate(x => window.sys.edit(...x), a), undo = () => edit("historyUndo", null), redo = () => edit("historyRedo", null);
  const clear = () => page.evaluate(() => { const x = document.getElementById("composer"); x.value = ""; x.dispatchEvent(new Event("input", {bubbles: true})); x.focus(); });

  await type("teh"); await edit("insertReplacementText", "The", 0, 3); await edit("insertText", " ");
  same([await val(), await sel()], ["The ", 4], is("a word corrected on the way, the only one in the box"));
  await type("cat adn"); await edit("insertReplacementText", "and", 8, 11); await edit("insertText", " "); await type("dog");
  same(await val(), "The cat and dog", is("and the next one"));
  await edit("insertReplacementText", "bat", 4, 7); same([await val(), await sel()], ["The bat and dog", 7], is("a word tapped and changed for a suggestion"));
  await clear(); await type("done "); await edit("deleteContentBackward", null, 4, 5); await edit("insertText", ". ");
  same(await val(), "done. ", is("two spaces: a full stop"));
  await clear(); await type("a **teh** b"); await edit("insertReplacementText", "the", 4, 7); same(await val(), "a **the** b", is("a bold word corrected keeps its marks"));
  await clear(); await type("- teh"); await edit("insertReplacementText", "the", 2, 5); await type(" x"); same(await val(), "- the x", is("a bullet's word"));
  // dictated text: pieces, then all of it written again, over a line's end too
  await clear(); await type("- "); await edit("insertText", "by"); await edit("insertText", "buy milk", 2, 4); await edit("insertDictationResult", "Buy milk and eggs", 2, 10);
  same(await val(), "- Buy milk and eggs", is("dictated words, corrected as they come"));
  await clear(); await type("so "); await edit("insertText", "first line\nsecond"); same(await val(), "so first line\nsecond", is("dictated words with a new line in them"));
  await edit("insertText", "First line.\nSecond line.", 3, 20); await type(" ok"); same(await val(), "so First line.\nSecond line. ok", is("and both lines written again"));
  await clear(); await type("see "); await page.evaluate(() => window.sys.compose(["n", "ni", "nih"], "日本")); await type("!"); same(await val(), "see 日本!", is("a word chosen from the keyboard's list"));
  // in a code block nothing is corrected
  await clear(); await type(F); await page.keyboard.press("Enter"); await type("teh = 1"); same(await edit("insertReplacementText", "the", 4, 7), false, is("no autocorrect in code"));
  same(await val(), `${F}\nteh = 1\n${F}\n`, is("the code as typed"));
  // the system's Undo needs a step of the browser's own: after a paste, a Return and an undo of ours there is one
  await clear(); await page.evaluate(() => window.sys.paste("one\ntwo")); await page.waitForTimeout(400);
  same([await val(), await page.evaluate(() => document.queryCommandEnabled("undo"))], ["one\ntwo", true], is("a paste can be undone from the keyboard's bar"));
  await undo(); same(await val(), "", is("and is, in one step")); await redo(); same(await val(), "one\ntwo", is("redo"));
  await clear(); await type("word"); await page.keyboard.press("Shift+Enter"); await page.waitForTimeout(400); same([await val(), await sel()], ["word\n", 5], is("the step made for Undo leaves words and caret alone"));
  await type("next"); await undo(); await undo(); await undo(); same(await val(), "", is("undo to the start"));
  // a tap on a bold word moves nothing; typing there goes where he tapped
  const words = "one two three four **boldword** and more words after it";
  await clear(); await type(words); await page.locator("#composer").tap({position: {x: 20, y: 18}}); await page.waitForTimeout(150);
  const place = () => page.evaluate(() => { const b = document.getElementById("composer"), r = b.querySelector(".strong").getBoundingClientRect(); return [r.left, r.width, b.clientHeight, b.querySelectorAll(".on").length].map(Math.round); });
  const before = await place(); await page.locator("#composer .strong").tap(); await page.waitForTimeout(150);
  same(await place(), before, is("a tap on a bold word moves nothing"));
  const at = await sel(); await type("x");
  same([await val(), at >= 19 && at <= 31], [words.slice(0, at) + "x" + words.slice(at), true], is("and he types where he tapped"));
  // a tap at the end of a line that ends in a look: he writes on after it, and Backspace takes its last letter
  for (const [t, more, want] of [["run `npm test`", " then deploy", "run `npm test` then deploy"], ["**bold**", "!", "**bold**!"], ["an *italic*", null, "an *itali*"], ["**bold**", "\n", "**bold**\n"]]) {
    await clear(); await type(t); await page.evaluate(() => document.getElementById("composer").blur()); await page.waitForTimeout(100);
    for (const past of [false, true]) { if (past) { await clear(); await type(t); await page.locator("#composer").tap({position: {x: 14, y: 18}}); await page.waitForTimeout(400); }
    const w = await page.evaluate(() => document.getElementById("composer").clientWidth); await page.locator("#composer").tap({position: {x: w - 14, y: 18}}); await page.waitForTimeout(150);
    if (past) await page.evaluate(() => { const l = document.querySelector("#composer .ln"); getSelection().setPosition(l, l.childNodes.length); }); // where a browser may put it for the blank space, too
    const shown = await page.evaluate(() => !!document.querySelector("#composer .on")); // a mark he sees is what Backspace takes
    if (more === null) await page.keyboard.press("Backspace"); else if (more === "\n") await page.keyboard.press("Enter"); else await type(more);
    same(await val(), more === null && shown ? t.slice(0, -1) : want, is(`a tap after ${t}, then ${more === null ? "Backspace" : JSON.stringify(more)}${past ? ", the box already in use" : ""}`)); }
  }
  same(errors, [], is("no error in the page"));
  await page.context().close();
}
await browser.close();
console.log(fails.length ? `${fails.length} FAILED` : "all passed");
process.exit(fails.length ? 1 : 0);
