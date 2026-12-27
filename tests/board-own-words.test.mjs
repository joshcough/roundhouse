// Story #527: a message he sent, drawn in its bubble as the message box showed it (board/src/Utils/MessageText.js,
// sentWith; drawn by Component.OwnWords). Its rows joined are always the text itself; what only happens to hold stars,
// dashes or numbers stays as typed. In a real page, copying included: node board/tools/own-bubbles.mjs
import {test} from "node:test";
import assert from "node:assert/strict";
import {sentWith, pieces} from "../board/src/Utils/MessageText.js";

// what is seen: <b> <i> <c> around looks, • and # before a list's lines, [info|code] for a block; and the text it came from
const TAG = {strong: "b", em: "i", code: "c"};
const seen = {
  text: t => t, look: k => () => xs => `<${TAG[k]}>${xs.join("")}</${TAG[k]}>`, words: xs => xs.join(""),
  list: ls => ls.map(l => (l.bullet ? "•" + l.nest + " " : "#" + l.mark) + l.words.join("") + l.end).join(""), block: b => `[${b.info}|${b.body}]` + b.end,
};
const kept = {
  text: t => t, look: () => m => xs => m + xs.join("") + m, words: xs => xs.join(""),
  list: ls => ls.map(l => l.mark + l.words.join("") + l.end).join(""), block: b => b.open + "\n" + b.body + "\n" + b.close + b.end,
};
const show = t => sentWith(seen, t).join(""), back = t => sentWith(kept, t).join("");

test("#527: bold, italics, code, lists and code blocks are drawn as the box drew them", () => {
  for (const [t, want] of [
    ["make it **bold**, *soft* and `code`.", "make it <b>bold</b>, <i>soft</i> and <c>code</c>."],
    ["**bold with *italic* in it**", "<b>bold with <i>italic</i> in it</b>"],
    ["run **/ship** now, in **/usr/local**", "run <b>/ship</b> now, in <b>/usr/local</b>"],
    ["(*maybe*) \"*yes*\" *this*, *done*.", "(<i>maybe</i>) \"<i>yes</i>\" <i>this</i>, <i>done</i>."],
    ["**Note:**this", "<b>Note:</b>this"],
    ["Get:\n- milk\n- **eggs**\n  - brown\n\nThanks", "Get:\n•0 milk\n•0 <b>eggs</b>\n•1 brown\n\nThanks"],
    ["2. two\n3) three", "#2. two\n#3) three"], // the numbers he typed, never counted anew
    ["see\n```js\nlet a = `x`;\n\n  **b**\n```\nok", "see\n[js|let a = `x`;\n\n  **b**]\nok"],
  ]) assert.equal(show(t), want);
});

const RAW = [
  "my_file_name.txt and __init__.py", "2 * 3 * 4", "2*3*4", "- ", "-", "* ", "1. ", "a\n- \nb", "**half", "`half", "*", "****", "(a)**2 + (b)**2",
  "src/*.js and lib/*.js", "src/*.js,lib/*.ts", "**/*.js lib/**", "src/**/*.js test/**/*.js", "**/node_modules/**", "*.js,*.ts", "count(*), sum(*)", "a.*b.*c", "(.*)-(.*)", "%*s %*d", "f(*args,**kwargs)", "(*p)+(*q)",
  "0 */2 * * *", "* 5 * * *", "*/5,*/10 * * * *", "# a heading stays words", "> a quote too", "---", "* * *", "```one line```", "```a```\nb\n```c```", "```\nnot closed\n", "```\nx\n``` and more",
  "[t](https://a.b/c) https://a.b/x*y*z", "<b>no</b> <img src=x onerror=alert(1)>", "+1 from me", "-5 degrees", "10.5 miles",
  "$ npm test **now**\n- one", "josh@mac ~ % ls *a* *b*", "  PASS   **a**\n  FAIL   `b`", "NAME\tSTATE\n- x\ty", // a terminal's
  "- old line\n+ new line", "@@ -1,2 +1,2 @@\n- old\n context", "* main\n  dev", "  dev\n* main\n  other",
];
test("#527: text that only happens to hold stars, dashes or numbers stays as typed", () => { for (const t of RAW) assert.equal(show(t), t); });

test("#527: whatever is sent, the rows hold every character of it, in order", () => {
  for (const t of [...RAW, "", "\n", "\n\n", "a\n\n", "- a\n", "- a\n\n- b\n\n\nc", "```\na\n```\n", "```js\n\n```\n```\nb\n\n```", "x".repeat(20000), "- **a** `b`\n".repeat(2000)]) assert.equal(back(t), t, JSON.stringify(t.slice(0, 40)));
  let seed = 11; const rnd = n => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
  const bits = ["*", "**", "`", "```", "\n", "\n", " ", "- ", "+ ", "1. ", "a", "é", "👍🏽", "  ", "```js", "/", ".", "$ ", "_"];
  for (let i = 0; i < 3000; i++) { const t = Array.from({length: 1 + rnd(18)}, () => bits[rnd(bits.length)]).join(""); assert.equal(back(t), t, JSON.stringify(t)); }
});

test("#527: the box and the bubble agree on what a mark is", () => {
  for (const t of ["src/*.js lib/*.js", "count(*), sum(*)", "```a```\nb\n```c```"]) assert.deepEqual(pieces(t), []);
  assert.deepEqual(pieces("*a* **b**").map(p => p.look), ["em", "strong"]);
});
