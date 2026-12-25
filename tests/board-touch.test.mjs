// To-dos #980 and #985 (the UI reviewers of #187 and #189): the board's controls under a finger, the lane bar on a phone,
// the gear at Huge, a lane's title beside its buttons, a note's Reply with a mouse, and the Work group's name in the app.
// Read from board/static/board.css, the source the build copies (a branch never carries the built bridge/board/). The
// real-pixel sweep: node board/tools/shots.mjs <port> --touch <out dir> (every lane at 390 and 1194, Default and Huge).
import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = p => fs.readFileSync(path.join(ROOT, p), "utf8");
const css = read("board/static/board.css").replace(/\/\*[\s\S]*?\*\//g, "");

// Every rule inside an @media whose query matches `query`, as {sels: [selector], body}.
function rulesIn(query) {
  const out = [];
  for (const m of css.matchAll(/@(?:media|container) ([^{]+)\{/g)) {
    if (!query.test(m[1])) continue;
    let i = m.index + m[0].length, depth = 1, start = i;
    for (; i < css.length && depth > 0; i++) { if (css[i] === "{") depth++; else if (css[i] === "}") depth--; }
    for (const r of css.slice(start, i - 1).matchAll(/([^{}]+)\{([^{}]*)\}/g)) out.push({sels: r[1].split(",").map(x => x.trim()), body: r[2]});
  }
  return out;
}
// Rules outside any @media.
const topRules = () => [...css.replace(/@(?:media|container)[^{]+\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(r => ({sels: r[1].split(",").map(x => x.trim()), body: r[2]}));
const has = (rules, sel, decl) => rules.some(r => r.sels.includes(sel) && decl.test(r.body));
const COARSE = /\(pointer: coarse\)/;

test("#980: under a finger the lane bar, the header's buttons, the To do lane's chips, the Project menu, and a note's Reply and ⋯ are at least 44 px tall", () => {
  const coarse = rulesIn(COARSE);
  const tall = /min-height:\s*44px/;
  const items = {
    "lane bar": [".tab"],
    "header buttons": [".top .help-btn", ".top .chip.conn", ".notice-open", ".top .linkish.cards", ".lane-btn"],
    "To do chips and the Project menu": [".subtab", ".proj-select"],
    "Chat": [".bubble .meta .reply-btn", ".bubble .meta .react-btn", ".chat .cards .linkish", ".compose-row .send", ".compose-row .attach"],
  };
  for (const [what, sels] of Object.entries(items)) for (const sel of sels) assert.ok(has(coarse, sel, tall), `${what}: ${sel} is at least 44 px tall under a finger`);
  for (const sel of [".top .help-btn", ".lane-btn:not(.mode)", ".bubble .meta .reply-btn", ".bubble .meta .react-btn", ".compose-row .send"])
    assert.ok(has(coarse, sel, /min-width:\s*44px/), `${sel} is at least 44 px wide under a finger`);
});

test("msg #1067: a row's own buttons stay drawn small (status-line text) with an invisible 44 px hit area, and Stop and Ask Claude share one line", () => {
  const coarse = rulesIn(COARSE);
  const hit = /width:\s*max\(100%,\s*44px\);\s*height:\s*max\(100%,\s*44px\)/;
  for (const sel of [".row-btn::after", ".row.todo .lead .title::after", ".row a.title::after", ".row button.tick::after", ".prio::after", ".row button.chip::after", ".row .q-submit::after", ".row .q-answer::after"])
    assert.ok(has(coarse, sel, hit), `${sel} is a 44 x 44 hit area at least`);
  for (const sel of [".row-btn", ".row button.chip", ".row button.tick", ".prio", ".row .q-submit"])
    assert.ok(!has(coarse, sel, /min-height/), `${sel} is not drawn taller under a finger`);
  assert.ok(!topRules().some(r => r.sels.some(x => /row-side/.test(x)) && /min-height/.test(r.body)), "Stop, Resume and Ask Claude are the small chip, not a 36 px button");
  assert.ok(!has(topRules(), ".row.just-finished > .chip", /min-height/), "Show in Finished is the small chip too");
  assert.ok(has(topRules(), ".status-text .row-side", /float:\s*right/), "a Work row's buttons end its status line, never a line of their own (to-do #1003)");
  assert.ok(has(coarse, ".row button.chip", /margin-top:\s*12px;\s*margin-bottom:\s*12px/), "two lines of small buttons are 44 px apart, so their hit areas do not overlap");
  for (const sel of [".lane-menu .chip", "button.group", ".step-input", ".watcher-run", ".watcher-card-head .send", ".watcher-pass-fold > summary", ".about-clear", ".react-opt"]) assert.ok(has(coarse, sel, /min-height:\s*44px/), `${sel} is 44 px under a finger`);
});

test("#985: the gear grows with Text size and matches the ? beside it (its drawing is sized in em, not a fixed 16 px)", () => {
  assert.ok(has(topRules(), ".gear-btn svg", /width:\s*1\.2em;\s*height:\s*1\.4em/));
  assert.ok(has(topRules(), ".top .help-btn", /width:\s*2\.4em/), "the gear and the ? are one width, with a mouse too");
});

test("#985: on a phone the lane bar wraps instead of cutting off a tab (it showed 'Jir' at 390 px Huge)", () => {
  const narrow = rulesIn(/max-width: 500px/);
  assert.ok(has(narrow, ".tabs", /flex-wrap:\s*wrap/), "the bar wraps on a phone");
});

test("#985: a lane's title is never shortened ('TO …' at 1194 px Huge with four lanes): its controls go under it as one group", () => {
  const top = topRules();
  assert.ok(has(top, ".lane-line", /flex-wrap:\s*wrap/));
  assert.ok(has(top, ".pane-title", /flex:\s*1 0 auto/), "the title does not shrink");
  assert.ok(has(top, ".lane-ctrls", /margin-left:\s*auto/), "List | Graph, ⋯ and × stay together at the right");
  assert.match(read("board/src/Component/Board.purs"), /HH\.div \[ cls \[ "lane-ctrls" \] \]\s*\(\s*modeSwitch l/, "the lane head groups its controls");
});

test("#985: with a mouse a note leaves room inside the lane for the Reply that floats beside it", () => {
  assert.ok(has(rulesIn(/\(hover: hover\)/), ".bubble", /max-width:\s*min\(85%,\s*calc\(100% - 4\.6em\)\)/));
});

test("#980: the app's Work group says Queued, as the board does (the two lists of group titles are the same)", () => {
  const board = [...read("board/src/Component/AgentsHelpers.purs").match(/^groups = \[(.*)\]$/m)[1].matchAll(/Tuple "(\w+)" "([^"]+)"/g)].map(m => [m[1], m[2]]);
  const app = [...read("swift/Sources/BridgeChat/AgentsStore.swift").match(/static let nowGroups: [^=]+= \[(.*)\]$/m)[1].matchAll(/\("(\w+)", "([^"]+)"\)/g)].map(m => [m[1], m[2]]);
  assert.deepEqual(app, board);
  assert.deepEqual(board.find(g => g[0] === "idle"), ["idle", "Queued"]);
  assert.doesNotMatch(read("swift/Sources/BridgeChat/AgentsPanel.swift"), /group\("[^"]+", id: "(look|working|paused|idle)"/, "the panel takes its titles from AgentsStore.nowGroups");
});

test("to-do #1003 (msg #1098: \"It just takes up its own whole row now. Like that is the problem.\"): a Work row's buttons sit at the right of its status line, and keep words beside them", () => {
  const top = topRules();
  assert.ok(has(top, ".status-line", /display:\s*flow-root/), "the status line holds its floated buttons");
  assert.ok(has(top, ".status-text .end", /white-space:\s*nowrap/), "the line's last word and its buttons never come apart");
  const narrow = rulesIn(/work-rows \(max-width: 420px\)/);
  assert.ok(has(narrow, ".status-text .row-side", /float:\s*none;\s*display:\s*inline/), "on a narrow lane the buttons follow the words at the line's end");
  assert.ok(has(top, ".row.just-finished > .jf-btns", /float:\s*right/), "View and Dismiss too");
  const coarse = rulesIn(COARSE);
  assert.ok(has(coarse, ".row .row-side button.chip", /margin-top:\s*0;\s*margin-bottom:\s*0/), "under a finger the buttons stay small on the line (their 44 px is the invisible area)");
  assert.ok(has(coarse, ".row .row-side", /row-gap:\s*22px/), "two lines of them are 44 px apart");
  const purs = read("board/src/Component/AgentsPanel.purs");
  assert.doesNotMatch(purs, /"agent-taps"|cls \[ "row-actions" \]/, "no separate line of row buttons is drawn");
  assert.match(read("board/tools/shots.mjs"), /--rows/, "the real-pixel sweep: node board/tools/shots.mjs <port> --rows <out dir>");
});

test("to-do #1257: nothing in the board makes a scroll wait on the page (no Halogen touch listener; every touch listener in Dom.js passive)", () => {
  // A Halogen HE.onTouchStart/onTouchMove is a listener the phone must answer before it scrolls: a drag that began on one
  // while the page was busy did nothing. The real-page proof: node board/tools/shots.mjs <port> --scroll <out dir>.
  // One exception (to-do #2494): a Plan card that can move. A finger that lifted it must hold the page still, and a phone
  // takes that answer only from a listener there before the touch. It says no only while a card is held (keepPage).
  const held = "HE.handler' (EventType \"touchmove\") (CardDrag.keepPage Nothing)", plan = "Component/PlanPanel.purs";
  assert.equal(read("board/src/" + plan).split(held).length, 2, "the movable card's, once");
  assert.match(read("board/src/Utils/CardDrag.js"), /keepPage = none => e => \{ if \(press && press\.touch && press\.state === "lifted" && e\.cancelable\) e\.preventDefault\(\); return none; \}/);
  for (const f of fs.readdirSync(path.join(ROOT, "board/src"), {recursive: true}).filter(f => f.endsWith(".purs")))
    assert.doesNotMatch(read(path.join("board/src", f)).replace(f === plan ? held : "\0", ""), /HE\.onTouch(Start|Move)|EventType "touch(start|move)"/, `${f} adds a touch listener a scroll would wait on`);
  const js = read("board/src/Utils/Dom.js");
  // each touchstart/touchmove listener's call ends with the passive options (the first "<handler>, <options>);" after it)
  const adds = [...js.matchAll(/addEventListener\("touch(?:start|move)"/g)].map(m => js.slice(m.index).match(/^[\s\S]*?(?:\}|\w), (opt|\{[^}]*\})\);/));
  assert.ok(adds.length >= 3, "Dom.js's touch listeners are found");
  for (const m of adds) assert.ok(m && (m[1] === "opt" || /passive: true/.test(m[1])), `passive: ${m && m[0].slice(0, 80)}`);
  assert.match(js, /const opt = \{capture: true, passive: true\};[\s\S]*watchLongPress[\s\S]*const opt = \{capture: true, passive: true\};/, "watchLongPress's options are passive");
});

test("to-do #1290: the chat with a card up, the pill, a small pull, the reactions bar after the lift", () => {
  // The real-page proof: node board/tools/shots.mjs <port> --scroll <out dir> (sections 4-7).
  const panel = read("board/src/Component/ChatPanel.purs");
  const log = panel.slice(panel.indexOf('cls [ "chatlog" ]'), panel.indexOf('"new-pill-row"'));
  assert.match(log, /testId "ai\.chat\.cards"/, "the cards are the log's last item (they scroll with it; a drag on one moves the log)");
  // to-do #2291: the pill's own row took 40 px from the log and moved what he read; it floats over the log's foot now
  // (iMessage's), in a row of no height, so its coming and going moves nothing
  assert.match(read("board/static/board.css"), /\.new-pill-row \{[^}]*height: 0/, "the New messages pill's row has no height: the log keeps its size");
  const js = read("board/src/Utils/Dom.js");
  assert.match(js, /export const chatAtEnd/, "a pull up leaves the end (no 40 px snap back)");
  assert.match(js, /addEventListener\("click", e => \{ if \(longPress\.eat\)/, "the lift after a long press is no tap");
  assert.match(read("board/src/Component/Board.purs"), /isNothing s\.reactOpen\) followEnd[\s\S]*follow = isNothing s\.reactOpen &&/, "an open reactions bar holds the log still");
});

test("to-do #1338: the chat's 1 s redraw skips unchanged notes; at Huge the newest note shows over a card; a size change keeps the end; a long press is not restarted by a busy page", async () => {
  // The real-page proof: node board/tools/shots.mjs <port> --scroll <out dir> (sections 8-10: the redraw at 340 and 520
  // notes, the long press with 520, Huge with the card up).
  const panel = read("board/src/Component/ChatPanel.purs");
  assert.match(panel, /HK\.div \[ cls \[ "chatlog-notes" \] \]/, "the notes are keyed");
  assert.match(panel, /HH\.lazy itemView \(keep sameCell k \(cellOf it\)\)/, "each note is drawn lazily from a cell kept while equal");
  // Every field of a cell is compared, or a note would keep an old drawing. Not refs and images: they are whole maps, and
  // `look` sums up what this note takes from them, so another note's picture redraws nothing here.
  const fields = [...panel.match(/^type Cell = \{(.*)\}$/m)[1].matchAll(/(\w+) ::/g)].map(m => m[1]);
  assert.ok(["it", "open", "busy", "look", "refs", "images"].every(f => fields.includes(f)), "the cell's fields are found: " + fields);
  assert.deepEqual(panel.match(/^sameCell a b = (.*)$/m)[1].split(" && ").sort(), fields.filter(f => f !== "refs" && f !== "images").map(f => `a.${f} == b.${f}`).sort(), "a cell is equal only with everything its drawing reads the same (its note, bar, microphone, pictures, references, questions)");
  assert.match(panel, /"data-follow"/, "the log says whether it follows its end");
  // Utils.Memo.keep: the object kept under a key comes back while the new one is equal, a changed one replaces it
  const {keep, keepOn} = await import(path.join(ROOT, "board/src/Utils/Memo.js"));
  const same = a => b => a.n === b.n;
  const a = {n: 1}, b = {n: 1}, c = {n: 2};
  assert.equal(keep(same)("t:x")(a), a);
  assert.equal(keep(same)("t:x")(b), a, "an equal value gives back the kept one (Halogen.HTML.lazy then skips the note)");
  assert.equal(keep(same)("t:x")(c), c, "a changed value is kept from now on");
  assert.equal(keep(same)("t:x")({n: 2}), c);
  let made = 0;
  assert.equal(keepOn("t:r")("words")(() => ++made), 1);
  assert.equal(keepOn("t:r")("words")(() => ++made), 1, "worked out once while its words stay the same");
  assert.equal(keepOn("t:r")("other")(() => ++made), 2);
  const js = read("board/src/Utils/Dom.js");
  assert.match(js, /export const watchChatEnd/, "a size change at the end keeps the log at its end");
  // to-do #2271: keepPlace follows the end only while it follows and nobody scrolls; else his place is kept
  assert.match(js, /if \(el\.dataset\.follow === "1"\) \{\n\s+if \(!userScrolling\(\)\) \{ toEnd\(el\)\(\);/, "only while it follows the end and nobody scrolls");
  assert.match(js, /if \(late <= 80\) count \+= 1;/, "a late tick does not start the press's count again");
  assert.doesNotMatch(js, /count = late > 80 \? 0/, "the old restart is gone");
  assert.match(read("board/src/Component/Board.purs"), /liftEffect watchChatEnd/, "new logs are watched on the tick");
  assert.ok(has(topRules(), ".chat .cards", /max-height: var\(--cards-max, none\); overflow-y: auto; overflow-anchor: none/), "the cards are cut only when watchChatEnd says so, and scroll inside");
  assert.ok(has(topRules(), '.chat .cards[data-more="1"]::after', /content: "More below ↓"; position: sticky; bottom: 0; margin-top: -26px/), "a cut card says there is more, over its edge");
  assert.ok(!has(topRules(), '.chat .cards[data-more="1"]::after', /pointer-events: none/), "a tap on it is the cards' own, not the option under it");
  assert.match(js, /const KEEP = 72, SMALL = 40, TINY = 200;/, "the newest note keeps 72 px; no cut of 40 px or less, none in a log under 200 px");
  assert.match(js, /attributeFilter: \["data-follow"\]/, "following again goes back to the end at once");
  assert.doesNotMatch(js, /style\.maxHeight = "none"/, "measuring the cards never unsets their cut (a cut card stopped scrolling)");
  assert.match(js, /c\.scrollTop \+ c\.clientHeight < c\.scrollHeight - 40 \? "1" : "0"/, "no More below for the last 40 px (it covered Send)");
  assert.match(js, /const cs = f\.closest\("\.cards"\); if \(cs\) cs\.scrollTop = cs\.scrollHeight;/, "Other… takes cut cards to their end");
  assert.match(js, /c\.scrollBy\(\{top: Math\.round\(c\.clientHeight \* 0\.7\)/, "a tap on More below scrolls the cards");
  const board = read("board/src/Component/Board.purs");
  assert.match(board, /when \(isNothing s\.reactOpen && s\.barFromEnd\) do/, "a bar opened at the end, once closed, goes back to the end");
  assert.match(board, /when \(up && st0\.barFromEnd\) \(H\.modify_ _ \{ barFromEnd = false \}\)/, "unless he scrolled up meanwhile");
});

test("to-dos #2138, #2143: a narrow or touch To do lane folds its From chips behind one Filters button; only a wide lane with a mouse has them out", () => {
  const top = topRules(), wide = rulesIn(/^todo-lane \(min-width: 481px\)/);
  assert.ok(has(top, ".panel-body:has(> .src-bar)", /container:\s*todo-lane \/ inline-size/), "the lane's own width decides, not the window's");
  assert.ok(has(top, ".subtab.todo-filters", /display:\s*flex/), "the button is drawn");
  assert.ok(has(top, ".src-bar.filters-body:not(.open)", /display:\s*none/), "the chips are shut until opened");
  assert.ok(has(wide, ".subtab.todo-filters", /display:\s*none/) && has(wide, ".src-bar.filters-body:not(.open)", /display:\s*flex/), "a wide lane: the chips, no button");
  assert.match(css, /@media not all and \(pointer: coarse\) \{\s*@container todo-lane \(min-width: 481px\)/, "never under a finger, however wide");
  assert.match(read("board/src/Component/TodosPanel.purs"), /cls \[ "src-bar", "filters-body", clsIf filtersOpen "open" \]/, "the From chips are what it folds");
  assert.ok(has(top, ".todo-filters.on", /background/), "it is lit while a filter is on");
});

test("to-do #2143: an opened question's answers are drawn 44 px tall under a finger, 36 px with a mouse", () => {
  // The real-page proof: node board/tools/shots.mjs <port> --reply <out dir>.
  assert.ok(has(topRules(), ".row.todo .q-options > button", /min-height:\s*36px;[^}]*margin-top:\s*0/));
  assert.ok(has(rulesIn(COARSE), ".row.todo .q-options > button", /min-height:\s*44px/));
});

test("to-dos #2469/#2494: a Plan row's Reply is the To do tab's own, 44 px to tap under a finger, on the card's state line", () => {
  // The real-page proof: node board/tools/plan-drag.mjs (Reply adds no height).
  assert.match(css, /@media \(pointer: coarse\), \(max-width: 500px\) \{ \.chip\.plan-ask-btn,[^}]*min-height: 44px/);
  assert.match(css, /\.plan-row \.row-reply, \.plan-row:hover \.row-reply, \.plan \.plan-row-askbtn \{[^}]*min-height: 44px; margin: -12px/);
  assert.match(read("board/src/Component/PlanList.purs"), /"row-reply", "plan-act-btn"/, "Reply is that button");
  assert.ok(!/plan-row-ask\b/.test(css), "no line of its own for it");
});

test("to-dos #2139 and #2063: a row's Reply is in the row, never floating over the card's edge, and is a 44 px button with its word under a finger", () => {
  // The real-page proof (no Reply covers a control, touch and mouse): node board/tools/shots.mjs <port> --reply <out dir>.
  const top = topRules(), coarse = rulesIn(COARSE);
  const all = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(r => ({sels: r[1].split(",").map(x => x.trim()), body: r[2]}));
  // the one absolute bar is a PR card's under a finger, in room its head keeps for it
  assert.deepEqual(all.filter(r => r.sels.some(x => /\.row-(act|reply|extra)\b/.test(x)) && /position:\s*(absolute|fixed)|z-index/.test(r.body)).flatMap(r => r.sels), [".row.change > .row-head > .row-act"]);
  assert.ok(has(coarse, ".row.change > .row-head", /padding-right:\s*calc\(72px \* var\(--ts, 1\)\)/), "the PR card's head keeps Reply's room");
  assert.ok(has(top, ".row-act", /display:\s*inline-flex/));
  assert.ok(has(coarse, ".row-reply", /min-width:\s*44px;[^}]*min-height:\s*44px/), "44 x 44 under a finger");
  assert.ok(has(coarse, ".row-reply .reply-word", /display:\s*inline/) && has(coarse, ".row-reply .reply-mark", /display:\s*none/), "its word under a finger");
  assert.ok(has(top, ".row-reply .reply-word", /display:\s*none/), "the small mark with a mouse");
  assert.ok(has(coarse, ".row-extra", /min-height:\s*44px/));
  assert.match(read("board/src/Utils/RowFit.js"), /:scope > \.row-act/, "the row's tags leave Reply its room");
  // to-do #2474: an opened to-do keeps its Reply in its head (in its detail it went below the screen's end)
  assert.deepEqual(all.filter(r => r.sels.some(x => /\.open\b[^,]*\.row-(act|reply)\b/.test(x)) && /display:\s*none|visibility:\s*hidden/.test(r.body)).flatMap(r => r.sels), [], "no rule hides an opened row's Reply");
});

test("#2057: the top bar on a phone: the chip has no long and short words, Search is the icon at every width, and at 500 px or less the wordmark is the icon (the name kept for a screen reader), the connection chip says its short word and the relay gauge steps aside; at the larger sizes the icon steps aside too (node board/tools/header-check.mjs measures it)", () => {
  assert.ok(!/plan-chip-long|plan-chip-short|search-btn-word/.test(css), "no long or short chip words and no Search word left in board.css");
  assert.ok(has(topRules(), ".search-btn svg", /width:\s*1\.15em/), "the magnifying glass grows with Text size");
  assert.ok(has(rulesIn(COARSE), ".search-btn", /min-width:\s*44px/), "search is 44 px wide under a finger");
  const phone = rulesIn(/max-width: 500px/);
  assert.ok(has(phone, ".brand .gold", /position:\s*absolute/) && has(phone, ".brand .gold", /clip:/), "the name is visually hidden, not removed");
  assert.ok(!has(phone, ".brand .gold", /display:\s*none/), "a screen reader still reads Roundhouse");
  assert.ok(has(phone, ".top .conn-word.has-short", /display:\s*none/) && has(phone, ".top .conn-word-short", /display:\s*inline/), "the connection chip's short word on a phone");
  assert.ok(has(topRules(), ".conn-word-short", /display:\s*none/), "the short word is not drawn on a wider screen");
  assert.ok(has(phone, ".top .relay-gauge", /display:\s*none/), "the relay gauge steps aside on a phone");
  assert.ok(has(phone, ".ts-big .brand-icon", /display:\s*none/), "at the larger sizes the icon steps aside");
});

test("to-dos #2198/#2204 (the reviews of #462, #464, #469): the Keys sheet over the notify button, its buttons and the search box 44 px under a finger, the search sheet held at the top, the top bar's controls over a popover's backdrop, the plan chip's sign in em, the to-do ticks clear of the lane divider", () => {
  const z = sel => +((topRules().find(r => r.sels.includes(sel) && /z-index/.test(r.body)) || {body: "z-index: 0"}).body.match(/z-index:\s*(\d+)/)[1]);
  assert.ok(z(".sheet") > z(".nr-notify"), "a sheet (Keys, Update) is drawn over Turn on notifications");
  assert.ok(z(".top > button") > z(".session-backdrop"), "a top-bar chip takes a tap while another chip's popover is open");
  assert.ok(has(rulesIn(COARSE), ".sheet-actions .chip", /min-height:\s*44px/) && has(rulesIn(COARSE), ".sheet-actions .send", /min-height:\s*44px/), "Reset layout and Close 44 px");
  assert.ok(has(rulesIn(COARSE), ".search-box", /min-height:\s*44px/), "the search box 44 px");
  const coarseBox = css.indexOf("@media (pointer: coarse) { .search-box { min-height: 44px; } }"), baseBox = css.indexOf(".search-box { flex: 1;");
  assert.ok(coarseBox > baseBox, "the touch rule comes after the base rule's 40 px");
  assert.ok(has(topRules(), ".sheet.search-sheet", /align-items:\s*flex-start/), "the search sheet stays at the top (no jump when results come)");
  assert.ok(has(topRules(), ".plan-chip .notice-sign svg", /width:\s*1\.15em/), "the plan chip's sign grows with Text size");
  assert.ok(has(rulesIn(/\(pointer: coarse\) and \(min-width: 600px\)/), ".row.todo button.tick", /margin-left:\s*8px/), "a tick clear of the divider's grab");
  assert.ok(has(rulesIn(COARSE), ".row.todo:not(.open) .row-meta", /padding-left:\s*9px/), "a leading +N keeps its 44 px inside the meta's clip");
});
