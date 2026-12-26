// To-do #2488 (#2331): the header half below is now every tab's (Chat too, `.board > .top`); the lane bar half stays off Chat.
// To-do #2277 ("I have to scroll down to see any wip"): the Work tab on a phone under a finger. The header is one slim
// row (the notice one line, cut with an ellipsis; with the question line up the notice takes a second row), the lane
// bar one row (the tabs scroll sideways, the Project menu stays at its right end without its word), and the first
// group's "Working" heading steps aside under the Filters line. Only on a phone under a finger with Work on: Chat, an
// iPad, a desktop and a narrow window with a mouse unchanged. Read from board/static/board.css (a branch never carries
// the built bridge/board/). The real-pixel sweep, the iPad and desktop compared to a baseline:
// node board/tools/shots.mjs <port> --worktab <out dir> [--baseline <worktab-wide.json>].
import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const css = fs.readFileSync(path.join(ROOT, "board/static/board.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

// Every rule inside an @media whose query matches `query`, as {sels: [selector], body}.
function rulesIn(query) {
  const out = [];
  for (const m of css.matchAll(/@media ([^{]+)\{/g)) {
    if (!query.test(m[1])) continue;
    let i = m.index + m[0].length, depth = 1;
    const start = i;
    for (; i < css.length && depth > 0; i++) { if (css[i] === "{") depth++; else if (css[i] === "}") depth--; }
    for (const r of css.slice(start, i - 1).matchAll(/([^{}]+)\{([^{}]*)\}/g)) out.push({sels: r[1].split(",").map(x => x.trim()), body: r[2]});
  }
  return out;
}
const WORK = ".board:not(:has(> .tabs .tab-chat.on))"; // the lane bar on every lane but Chat (#2251's own arrangement)
const TOP = ".board > .top"; // to-do #2488: the header half is one top bar on EVERY tab, Chat too
const PHONE = /^\(max-width: (500|360)px\) and \(hover: none\) and \(pointer: coarse\)\s*$/;
const has = (rules, sel, decl) => rules.some(r => r.sels.includes(sel) && decl.test(r.body));
const CHAT_CAMERA = ".tabs:has(.bar-chat-mode):has(> .capture-btn)"; // story #512: Chat's own two rows, which share the strip's rule
const scoped = s => s.startsWith(WORK) || s.startsWith(TOP) || s.startsWith(".pane.p-agents") || s.replace(/^\.ts-big /, "").startsWith(CHAT_CAMERA);
const work = () => rulesIn(PHONE).filter(r => r.sels.some(scoped));

test("#2277 / #2488: every compact rule sits in the phone-under-a-finger query; the lane bar's leave Chat out, the header's are every tab's", () => {
  const all = [...css.matchAll(/([^{}@]+)\{[^{}]*\}/g)].map(m => m[1]).filter(s => s.includes(WORK));
  assert.ok(all.length >= 10, "the rules exist");
  const inside = new Set(work().flatMap(r => r.sels));
  for (const s of all.flatMap(x => x.split(",").map(y => y.trim()))) assert.ok(inside.has(s), `only on a phone under a finger: ${s}`);
  for (const r of work()) for (const s of r.sels) assert.ok(scoped(s), `scoped: ${s}`);
  assert.ok(!all.some(s => s.split(",").some(x => x.trim().startsWith(`${WORK} > .top`))), "no header rule is left off Chat (to-do #2488: one top bar on every tab)");
  assert.ok(!work().some(r => r.sels.some(s => s.startsWith(`${WORK} > .top`))), "no header rule is left off Chat");
});

test("#2277 / #2488: the header is one slim row on every tab; the question and the notice share one status row under it", () => {
  const w = work();
  assert.ok(!has(w, `${TOP} .status`, /display:\s*contents/), "the status line is never in the bar's row (it pushed Search to a second row off Chat and moved the chips)");
  assert.ok(has(w, `${TOP} .status`, /flex-wrap:\s*nowrap/), "the question and the notice one row");
  assert.ok(has(w, `${TOP} > .plan-chip`, /margin-left:\s*auto/) && has(w, `${TOP} > .plan-chip ~ .chip.conn`, /margin-left:\s*0/), "the right-hand group starts at the percent, not against the icon");
  assert.ok(has(w, `${TOP} .notice-text`, /white-space:\s*nowrap/) && has(w, `${TOP} .notice-text`, /text-overflow:\s*ellipsis/), "the notice one line");
  assert.ok(has(w, `${TOP} .linkish.cards`, /text-overflow:\s*ellipsis/), "the question line one line");
  assert.ok(!w.some(r => r.sels.some(s => /\.(chip\.conn|help-btn|search-btn|notice-open|linkish\.cards|tab|proj-select)$/.test(s)) && /(?:^|[;\s])(?:min-)?height:\s*(?:[0-3]?\d|4[0-3])px/.test(r.body)), "no control under 44 px");
});

test("#2277: the lane bar is one row: the tabs keep their width and scroll in their own strip, Project beside it without its word", () => {
  const w = work();
  assert.ok(/HH\.span \[ cls \[ "tab-strip" \] \] \(map \(chip <<< lanePane\)/.test(fs.readFileSync(path.join(ROOT, "board/src/Component/Board.purs"), "utf8")), "Component.Board draws the chips in a strip");
  assert.ok(/(^|\})\s*\.tab-strip\s*\{\s*display:\s*contents/.test(css), "the strip is no box anywhere else (an iPad, a desktop)");
  assert.ok(has(w, `${WORK} > .tabs`, /flex-wrap:\s*nowrap/), "one row");
  assert.ok(has(w, `${WORK} > .tabs .tab-strip`, /overflow-x:\s*auto/) && has(w, `${WORK} > .tabs .tab-strip`, /min-width:\s*0/), "the strip scrolls by itself");
  assert.ok(has(w, `${WORK} > .tabs .tab`, /flex:\s*none/), "a tab never squeezed under its words");
  assert.ok(has(w, `${WORK} > .tabs .proj-pick`, /flex:\s*none/) && !has(w, `${WORK} > .tabs .proj-pick`, /position:\s*sticky/), "the Project menu beside the strip, never over a tab");
  assert.ok(has(w, `${WORK} > .tabs .proj-pick.on::after`, /border:\s*1px solid var\(--accent\)/) && has(w, `${WORK} > .tabs .proj-pick.on::after`, /inset:\s*6px/), "narrowed, it keeps its accent edge, drawn 6 px off the bar's lines (to-do #2306)");
  assert.ok(has(w, `${WORK} > .tabs .proj-word`, /display:\s*none/), "its word dropped");
});

test("#2277 / #2306: the state groups' headings (Working, Paused, Queued) step aside together under the Filters line; the other groups keep theirs", () => {
  const w = work();
  for (const g of ["working", "paused", "idle"]) assert.ok(has(w, `.pane.p-agents .rows > [data-testid="ai.agents.group.${g}"]`, /display:\s*none/), `${g} heading steps aside`);
  assert.ok(!w.some(r => r.sels.some(s => /group\.(justFinished|watchers)/.test(s)) && /display:\s*none/.test(r.body)), "no other heading hidden");
});

test("#2306: the real select keeps the 16 px floor (iOS zooms the page on focus into a smaller one, #410)", () => {
  assert.ok(/textarea, select, input[^{]*\{\s*font-size:\s*max\(16px, 1em\)\s*!important/.test(css), "the global floor stands");
  assert.ok(!work().some(r => r.sels.some(s => /proj-select$/.test(s)) && /font-size/.test(r.body)), "no phone rule sets the select's own size");
});

test("#2306: the question pill drops the rest of its sentence, the Project menu is the tabs' size, the open notice panel does not repeat the pill", () => {
  const w = work();
  assert.ok(has(w, `${TOP} .linkish.cards .q-rest`, /display:\s*none/), "the pill says \"1 question\" only");
  assert.ok(has(w, `${WORK} > .tabs .proj-face`, /font-size:\s*14px/) && has(w, `${WORK} > .tabs .proj-select`, /opacity:\s*0/), "the Project menu looks the tabs' 14 px: a 14 px face under an invisible select");
  assert.ok(has(w, `${TOP} .notices-list .notice-item:first-child .notice-body > span:first-child`, /display:\s*none/), "the panel's first notice does not repeat the pill's words");
});

test("#2477: under a finger the Work card's chevron and \"#n\" sit as with a mouse; their 44 px targets are ::after areas", () => {
  const coarse = rulesIn(/^\(pointer: coarse\)\s*$/);
  assert.ok(!coarse.some(r => r.sels.includes(".ticket-chev") && /(?:^|[;\s])width:/.test(r.body)), "the chevron keeps its drawn 1.1em (no 30 px box)");
  assert.ok(!coarse.some(r => r.sels.includes("button.ticket-link") && /justify-content:\s*center|min-width:\s*44px/.test(r.body)), "\"#n\" not centred in a 44 px box");
  assert.ok(has(coarse, "button.ticket-link::after", /min-width:\s*44px/) && has(coarse, ".ticket-chev::after", /inset:\s*0 -3px 0 -25px/), "both keep a 44 px wide target");
});
