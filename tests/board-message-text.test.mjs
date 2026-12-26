// #527 (docs/plans/2026-12-24-message-box.md): the rules of the message box that shows formatting as you type
// (board/src/Utils/MessageText.js). The one every other leans on: whatever is in the box, its pieces joined are the text
// itself, so what is sent is what the plain text box would have sent. The box itself, in a real page:
// node board/tools/message-box.mjs <port> <out dir>
import {test} from "node:test";
import assert from "node:assert/strict";
import {lastLetter, sparing, move, nextLetter, seen, parse, join, pieces, looks, applyEdit, diff, newline, backspace, deleteForward, widen, replace, wrapCode, codeLike, leaveCode, takesReturn, mapSet, view, straight, createHistory, normal} from "../board/src/Utils/MessageText.js";

// "|" is the caret (or both ends of a selection); the edit's caret is drawn back the same way
const at = s => { const a = s.indexOf("|"), rest = s.replace("|", ""), z = rest.indexOf("|"); return z < 0 ? {t: rest, a, b: a} : {t: rest.replace("|", ""), a, b: z}; };
const run = (f, s, ...more) => { const {t, a} = at(s), e = f(parse(t), a, ...more); return e && draw(t, e); };
const draw = (t, e) => { const out = applyEdit(t, e); return out.slice(0, e.caret) + "|" + out.slice(e.caret); };
const cut = (s, ins) => { const {t, a, b} = at(s); return draw(t, replace(parse(t), a, b, ins)); };

const CASES = [
  "", " ", "\n", "\n\n", "words", "an empty line at the end\n", "two at the end\n\n", "  spaces  kept  ", "\ttab",
  "**bold** and *italic* and `code`", "***both***", "**bold with *italic* inside**", "**", "****", "*", "* ", "`", "``", "`` ` ``", "**half", "half**", "*half", "`half",
  "2 * 3 * 4", "a*b*c", "**a** **b**", "*a**b*", "- one\n- two", "- one\n  - two\n    - three\n- four", "* star\n+ plus", "-", "- ", "1. one\n2. two\n10) ten", "1.", "---", "- - -", "***",
  "```\ncode\n```", "```js\nlet a = `x`;\n\n\n  if (a) {\n\tb();\n  }\n```", "```", "```\n", "```\n```", "```\nnot closed\n**bold**", "before\n```\na\n```\nafter\n```\nb\n```", "```\n- not a list\n**not bold**\n```\n",
  "a ```b``` c", "```one line```", "👩‍👩‍👧 **👍🏽** `é` ́ 日本語 *ñ*", "https://a.b/x*y*z and [t*x*t](https://a.b/*) end", "> quote *this*", "# head **line**", "\u00a0nbsp", "``` \n x \n ```",
  "x".repeat(20000), Array.from({length: 2000}, (_, i) => `- line ${i} **b** \`c\``).join("\n"), "*".repeat(3000), "`".repeat(3001), "```\n" + "long code \n".repeat(1500) + "```",
];

test("#527: every text's pieces, joined, are the text itself; so are the lines as drawn", () => {
  const src = v => v.kids.map(function f(k) { return typeof k === "string" ? k : k.kids.map(f).join(""); }).join("");
  for (const t of CASES) {
    const p = parse(t);
    assert.equal(join(p), t, JSON.stringify(t.slice(0, 60)));
    assert.equal(p.lines.map((_, i) => src(view(p, i))).join("\n"), t, "drawn: " + JSON.stringify(t.slice(0, 60)));
    const off = parse(t, new Set(looks(p))); // every look taken back by undo: still the same text
    assert.equal(join(off), t);
  }
});

test("#527: random texts of marks, cut anywhere and typed one character at a time, keep every character", () => {
  let seed = 7; const rnd = n => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
  const bits = ["*", "**", "`", "```", "\n", "\n", " ", "- ", "1. ", "a", "é", "👍🏽", "  ", "```js"];
  for (let i = 0; i < 1500; i++) {
    const t = Array.from({length: 1 + rnd(18)}, () => bits[rnd(bits.length)]).join(""), p = parse(t);
    assert.equal(join(p), t);
    const a = rnd(t.length + 1), b = a + rnd(t.length - a + 1), [x, y] = widen(p, a, b);
    assert.ok(x <= a && y >= b, "a cut never takes less than what was selected");
    const e = replace(p, a, b, ""), out = applyEdit(t, e);
    assert.ok(e.caret >= 0 && e.caret <= out.length, JSON.stringify([t, a, b, e]));
    const c = rnd(t.length + 1), now = t.slice(0, c) + "Z" + t.slice(c), d = diff(t, now, c + 1);
    assert.deepEqual([d.at, d.del, d.ins], [c, 0, "Z"]);
    for (const f of [newline, backspace, deleteForward]) { const g = f(p, c); if (g) { const o = applyEdit(t, g); assert.ok(g.caret >= 0 && g.caret <= o.length, f.name + JSON.stringify([t, c, g])); } }
  }
});

test("#527: what has a look, and what is still being typed and has none", () => {
  const names = t => pieces(t).map(x => x.look + ":" + x.text);
  assert.deepEqual(names("**bold** and *italic* and `code`"), ["strong:bold", "em:italic", "code:code"]);
  assert.deepEqual(names("(*a*) \"**b**\" 日本*c*"), ["em:a", "strong:b", "em:c"]);
  assert.deepEqual(names("- one\n1. two"), ["bullet:one", "number:two"]);
  assert.deepEqual(names("```js\na\n\nb\n```"), ["block:a\n\nb"]);
  for (const t of ["**half", "*half", "`half", "```", "```\nopen", "```\n```", "2 * 3 * 4", "Sizes 2*3*4 and 5*6 px, a*b*c", "2**3**4", "---", "-", "``"]) assert.deepEqual(names(t), [], t);
  assert.deepEqual(names("- "), ["bullet:"], "a bullet at once, as Slack does");
  assert.deepEqual(names("```\n**x**\n- y\n```"), ["block:**x**\n- y"], "code is code");
});

test("#527: three backticks and Return open a block; Return adds a line; an empty last line leaves it", () => {
  assert.equal(run(newline, "```|"), "```\n|\n```\n");
  assert.equal(run(newline, "see\n```js|"), "see\n```js\n|\n```\n");
  assert.equal(run(newline, "```|\nafter"), "```\n|\n```\nafter");
  assert.equal(run(newline, "```|\n```\nold\n```"), "```\n|\n```\n```\nold\n```", "over a block that is there: its own fence, the old one kept");
  assert.equal(run(newline, "```\na|\n```"), "```\na\n|\n```");
  assert.equal(run(newline, "```\na|b\n```"), "```\na\n|b\n```");
  assert.equal(run(newline, "```\na\n|\n```"), "```\na\n```\n|");
  assert.equal(run(newline, "```\na\n|\n```\nnext"), "```\na\n```\n|next");
  assert.equal(run(newline, "```\na\n|\n```", true), "```\na\n\n|\n```", "Shift-Return: always a line");
  assert.equal(run(newline, "```\na\n|\nb\n```"), "```\na\n\n|\nb\n```", "an empty line in the middle stays code");
  assert.equal(run(newline, "```\n|\n```\n"), "|\n", "nothing in it: the block goes");
  const {t, a} = at("```|"); assert.ok(takesReturn(parse(t), a));
  for (const s of ["words|", "- item|", "```\na\n```|", "```\na\n```\n|", "`x`|"]) { const c = at(s); assert.equal(takesReturn(parse(c.t), c.a), false, s + ": Return is the send key's"); }
});

test("#527: Return in a list goes on with it, and an empty item leaves it", () => {
  assert.equal(run(newline, "- one|"), "- one\n- |");
  assert.equal(run(newline, "  * one|"), "  * one\n  * |");
  assert.equal(run(newline, "9. nine|"), "9. nine\n10. |");
  assert.equal(run(newline, "1. a|\n2. b\n3. c\nwords\n4. d"), "1. a\n2. |\n3. b\n4. c\nwords\n4. d", "the items after it count on");
  assert.equal(run(newline, "1. a|\n   1. x\n   2. y\n2. b"), "1. a\n2. |\n   1. x\n   2. y\n3. b", "past an item's own items");
  assert.equal(run(newline, "1. a|b\n1. c"), "1. a\n2. |b\n1. c", "a list numbered his own way is left alone");
  assert.equal(run(newline, "- one\n- |"), "- one\n|");
  assert.equal(run(newline, "- one\n  - |"), "- one\n- |");
  assert.equal(run(newline, "words|"), "words\n|");
});

test("#527: Backspace and Delete never land in a mark he cannot see", () => {
  assert.equal(run(backspace, "- |one"), "|one");
  assert.equal(run(backspace, "2. |two"), "|two");
  assert.equal(run(backspace, "x\n```\n|a\nb\n```\ny"), "x\n|a\nb\ny");
  assert.equal(run(backspace, "```\na\n```\n|"), "```\na|\n```");
  assert.equal(run(backspace, "```\na\n```\n|b"), "```\na|\n```\nb");
  assert.equal(run(backspace, "wor|ds"), null);
  assert.equal(run(deleteForward, "```\na|\n```\nb"), "```\na|\n```\nb");
  assert.equal(run(deleteForward, "x|\n```\na\n```"), "x|\n```\na\n```");
  assert.equal(run(deleteForward, "|\n```\na\n```"), "```\n|a\n```");
  assert.equal(run(deleteForward, "x|\n- y"), "x|y");
  assert.deepEqual([nextLetter("ab", 0), nextLetter("a👩‍👩‍👧b", 1), nextLetter("a", 1)], [1, "👩‍👩‍👧".length, 0]);
  assert.deepEqual([lastLetter("ab", 2), lastLetter("a👩‍👩‍👧", 1 + "👩‍👩‍👧".length), lastLetter("a", 0)], [1, "👩‍👩‍👧".length, 0]);
  assert.deepEqual([seen(parse("- one"), 0), seen(parse("- one"), 3), seen(parse("1. one"), 0)], [2, 3, 0]);
});

test("#527: a cut takes the marks with the words, and never leaves half a code block", () => {
  assert.equal(cut("a **|bold|** b"), "a | b");
  assert.equal(cut("a **b|ol|d** b"), "a **b|d** b");
  assert.equal(cut("a **|bold|** b", "new"), "a **new|** b", "typing over the words keeps their look");
  assert.equal(cut("```\n|a\nb\n```\n|"), "|", "all of it");
  assert.equal(cut("- |one\n- two|"), "|");
  assert.equal(cut("x|x\n```\na\nb|b\n```\ny"), "x|\n```\nb\n```\ny");
  assert.equal(cut("```\na|a\nb\n```\ny|y"), "```\na|\n```\ny");
  assert.equal(cut("```\na|a\n```\nx\n```\nb|b\n```"), "```\na|b\n```");
  assert.equal(cut("```\na|a\nb|b\n```"), "```\na|b\n```");
});

test("#527: a delete spares the marks of words that stay; moved words keep theirs, in one step", () => {
  assert.deepEqual(sparing(parse("a *i*."), 4, 6), [5, 6]);
  assert.deepEqual(sparing(parse("a **b**c"), 5, 8), [7, 8]);
  assert.deepEqual(sparing(parse("a **b** c"), 1, 4), [1, 2]);
  assert.deepEqual(sparing(parse("**a `b`** c"), 6, 10), [9, 10], "one inside the other");
  assert.deepEqual(sparing(parse("a **b** c"), 0, 9), [0, 9]);
  const go = s => { const {t, a, b} = at(s.replace("^", "")), to = s.replaceAll("|", "").indexOf("^"), e = move(parse(t), a, b, to); return e && draw(t, e); };
  assert.equal(go("one |two |three^"), "one threetwo |");
  assert.equal(go("^one |two |three"), "two |one three");
  assert.equal(go("a **|b|** c^"), "a  c**b**|");
  assert.equal(go("a |b^c| d"), null);
});

test("#527: a paste becomes a code block with every line and space kept", () => {
  const wrap = s => { const {t, a, b} = at(s); return draw(t, wrapCode(t, a, b)); };
  assert.equal(wrap("|  $ ls  -l\n\n\ttotal 8|"), "```\n  $ ls  -l\n\n\ttotal 8\n```\n|");
  assert.equal(wrap("see |a\nb\n| ok"), "see \n```\na\nb\n```\n| ok");
  assert.equal(wrap("see\n|a\nb|\nmore"), "see\n```\na\nb\n```\n|more");
  for (const t of ["a\nb", "$ npm test", "  indented", "x = 1;", "a\tb"]) assert.ok(codeLike(t), t);
  for (const t of ["", "one plain line", "one line\n", "```\nfenced\n```"]) assert.ok(!codeLike(t), t);
  assert.equal(normal("a\r\nb\rc"), "a\nb\nc", "line ends as a text box gives them");
});

test("#527: an arrow key leaves a block at the top or the foot of the message", () => {
  assert.equal(run(leaveCode, "```\na|\n```", true), "```\na\n```\n|");
  assert.equal(run(leaveCode, "```\n|a\n```", false), "|\n```\na\n```");
  assert.equal(run(leaveCode, "```\na|\n```\nx", true), null, "a line is there: the browser goes to it");
  assert.equal(run(leaveCode, "```\n|a\nb\n```", true), null);
});

test("#527: undo's plain characters stay plain through later edits", () => {
  const p = parse("x **b**"), off = new Set(looks(p));
  assert.deepEqual(looks(parse("x **b**", off)), []);
  const e = {at: 0, del: 1, ins: "long"}, now = applyEdit("x **b**", e);
  assert.deepEqual(looks(parse(now, mapSet(off, e))), []);
  assert.deepEqual([...mapSet(off, {at: 0, del: 7, ins: ""})], []);
});

test("#527: history: a run of typing is one step, a look is its own, a new edit drops what was undone", () => {
  const h = createHistory(4), s = t => ({text: t});
  h.reset(s(""));
  h.push(s("a"), "type", 0); h.push(s("ab"), "type", 500); h.push(s("ab c"), "type", 5000);
  assert.deepEqual([h.undo().text, h.undo().text, h.undo()], ["ab", "", null]);
  assert.deepEqual([h.redo().text, h.redo().text, h.redo()], ["ab", "ab c", null]);
  h.undo(); h.push(s("x"));
  assert.equal(h.redo(), null);
  for (const t of ["1", "2", "3", "4", "5"]) h.push(s(t));
  assert.deepEqual([h.undo().text, h.undo().text, h.undo().text, h.undo()], ["4", "3", "2", null], "at most `max` steps");
});

test("words put in the place of a bullet's only words leave the bullet; a cut of them does not", () => {
  const p = parse("- by");
  assert.equal(applyEdit("- by", replace(p, 2, 4, "buy milk")), "- buy milk");
  assert.equal(applyEdit("- by", replace(p, 2, 4, "")), "");
  assert.equal(applyEdit("- a\n- b", replace(parse("- a\n- b"), 2, 7, "x")), "x");
});

test("in code a keyboard's curly quotes and long dash are the plain ones", () => {
  assert.equal(straight("\u201ca\u201d \u2018b\u2019 \u2014 \u2026"), "\"a\" 'b' -- ...");
});

test("the history says when a step is new, and joins a typing run without a limit when told to", () => {
  const h = createHistory(300, Infinity), s = t => ({text: t});
  h.reset(s(""));
  assert.equal(h.push(s("a"), "type", 0), true);
  assert.equal(h.push(s("ab"), "type", 60000), false);
  h.stop();
  assert.equal(h.push(s("abc"), "type", 60001), true);
  assert.equal(h.undo().text, "ab"); assert.equal(h.undo().text, "");
});
