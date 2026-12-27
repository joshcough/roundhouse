// #527 (docs/plans/2026-12-24-message-box.md): the message box's rules, with no DOM. The box holds plain Markdown and
// nothing else; these say how it looks (parse: lines and pieces that joined are the text again) and what a key that is
// more than one character does (each answers with one edit of the text). A piece has a look only where the board's
// Markdown (Utils.Markdown, the notes' own) would give it one; a star inside a word or a sum (2*3*4) has none here. Offsets are UTF-16 units, as the DOM counts.
//
// An edit is {at, del, ins, caret}: `del` characters at `at` replaced by `ins`, the caret then at `caret`.
// `plain` (a Set of offsets) holds the looks an undo took back: a mark that starts there stays plain characters.

const FENCE = "```";
const isFence = l => /^\s*```[^`]*$/.test(l); // "```one line```" is words with backticks in them, no fence
const isRule = l => { const t = l.replaceAll(" ", ""); return t.length >= 3 && /^(-+|\*+|_+)$/.test(t); };
const BULLET = /^(\s*)[-*+] /, NUMBER = /^(\s*)(\d{1,9})([.)]) /;
const tight = t => t !== "" && !t.startsWith(" ") && !t.endsWith(" ");
const NONE = new Set();
const PUNCT = /^[\p{P}\p{S}]/u;
// a letter or digit right before a star: the star is his own (2*3*4), not a mark; scripts written with no spaces excepted
const inWord = (s, i) => { const c = s.slice(0, i).match(/.$/su); return !!c && /[\p{L}\p{N}]/u.test(c[0]) && !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(c[0]); };

// May the stars at i and j (m of them each) be a pair of marks? Not when they are a file pattern's, a sum's, a call's or
// a regular expression's: src/*.js, **/*.ts, count(*), a.*b.*c, %*d.
const pair = (s, i, j, m) => {
  const words = s.slice(i + m, j), before = s[i - 1] || "", last = words.slice(-1), next = s.slice(j + m, j + m + 2);
  if (!tight(words) || inWord(s, i) || /[/\\.$=%)\]}]/.test(before)) return false;
  if (/^[)\]},;:]/.test(words) || /^\.[\p{L}\p{N}*]/u.test(words) || /[([{\\]/.test(last)) return false;
  if (last === "/" && (m === 1 || words[0] === "/")) return false;
  if (PUNCT.test(last) && (next[0] === "/" || m === 1 && /^[*\p{L}\p{N}]/u.test(next))) return false;
  return !(m === 1 && /^\.[\p{L}\p{N}]/u.test(next));
};

export const normal = s => String(s == null ? "" : s).replace(/\r\n?/g, "\n");

// One line's marks (Utils.Markdown.inline): [{k: "text" | "code" | "strong" | "em", a, b, m, kids}], a and b absolute,
// m the length of the mark at each end. The pieces follow each other with no gap.
export function inline(s, base = 0, plain = NONE) {
  const out = [], n = s.length;
  let start = 0, i = 0;
  const text = (a, b) => { if (b > a) out.push({k: "text", a: base + a, b: base + b}); };
  const piece = (k, m, end) => {
    text(start, i);
    const a = base + i, b = base + end;
    out.push({k, a, b, m, kids: k === "code" ? [{k: "text", a: a + m, b: b - m}] : inline(s.slice(i + m, end - m), a + m, plain)});
    start = i = end;
  };
  while (i < n) {
    const c = s[i], off = plain.has(base + i);
    if (c === "`") {
      const j = s.indexOf("`", i + 1);
      if (!off && j > i + 1) piece("code", 1, j + 1); else i++;
    } else if (c === "*" && s[i + 1] === "*") {
      const j = s.indexOf("**", i + 2);
      if (!off && j > i + 2 && pair(s, i, j, 2)) piece("strong", 2, j + 2); else i += 2;
    } else if (c === "*") {
      const j = s.indexOf("*", i + 1);
      if (!off && j > i + 1 && pair(s, i, j, 1)) piece("em", 1, j + 1); else i++;
    } else if (c === "[" && /^\[[^\]]+\]\(https?:\/\/[^\s"<>)]+\)/i.test(s.slice(i))) {
      i += s.slice(i).match(/^\[[^\]]+\]\([^)]*\)/)[0].length; // a link stays as written; a * in it is no mark
    } else if ((c === "h" || c === "H") && /^https?:\/\/\S/i.test(s.slice(i, i + 9))) {
      while (i < n && !/\s/.test(s[i])) i++;
    } else i++;
  }
  text(start, n);
  return out;
}

// The text's lines: {at, end, src, kind, body, nodes}. kind: "text", "bullet", "number", "code", "open" and "close" (a
// block's fence lines). body: where the words start (after a list's mark). A fence with no partner is plain text: it is
// being typed. So is a pair with no line between them (there would be nothing to see).
export function parse(text, plain = NONE) {
  const lines = [];
  let at = 0;
  for (const src of text.split("\n")) { lines.push({at, end: at + src.length, src, kind: "text", body: at, nodes: null, block: null}); at += src.length + 1; }
  const fences = [];
  lines.forEach((l, i) => { if (isFence(l.src)) { l.fence = true; if (!plain.has(l.at)) fences.push(i); } });
  const blocks = [];
  for (let f = 0; f + 1 < fences.length; f += 2) {
    const open = fences[f], close = fences[f + 1];
    if (close === open + 1) continue;
    const block = {open, close, info: lines[open].src.trim().slice(3).trim()};
    blocks.push(block);
    lines[open].kind = "open"; lines[close].kind = "close";
    for (let i = open + 1; i < close; i++) lines[i].kind = "code";
    for (let i = open; i <= close; i++) lines[i].block = block;
  }
  for (const l of lines) {
    if (l.kind !== "text" || l.src.trim().startsWith(FENCE)) { l.nodes = l.src === "" ? [] : [{k: "text", a: l.at, b: l.end}]; continue; }
    const m = isRule(l.src) || plain.has(l.at) ? null : l.src.match(BULLET) || l.src.match(NUMBER);
    if (m) {
      l.kind = m[2] ? "number" : "bullet"; l.indent = m[1]; l.mark = m[0].slice(m[1].length); l.body = l.at + m[0].length;
      l.nest = [...m[1]].reduce((n, c) => n + (c === "\t" ? 2 : 1), 0) >> 1;
    }
    l.nodes = inline(text.slice(l.body, l.end), l.body, plain);
  }
  return {text, lines, blocks, fences};
}

export const lineAt = (p, at) => {
  let lo = 0, hi = p.lines.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (p.lines[mid].at <= at) lo = mid; else hi = mid - 1; }
  return lo;
};

// The pieces of a parse, in order, joined: always the text (the rule every other one leans on).
export const join = p => p.lines.map(l => p.text.slice(l.at, l.body) + l.nodes.map(function src(n) {
  return n.k === "text" ? p.text.slice(n.a, n.b) : p.text.slice(n.a, n.a + n.m) + n.kids.map(src).join("") + p.text.slice(n.b - n.m, n.b);
}).join("")).join("\n");

// Where each look starts: a fence line, a list's line, an inline mark.
export function looks(p) {
  const out = [];
  const walk = ns => { for (const n of ns) if (n.k !== "text") { out.push(n.a); walk(n.kids); } };
  for (const l of p.lines) { if (l.kind !== "text" && l.kind !== "code") out.push(l.at); if (l.kind !== "code") walk(l.nodes); }
  return out;
}

export const mapAt = (at, e) => at < e.at ? at : at >= e.at + e.del ? at - e.del + e.ins.length : null;
export const mapSet = (set, e) => { const out = new Set(); for (const x of set) { const y = mapAt(x, e); if (y != null) out.add(y); } return out; };
export const applyEdit = (text, e) => text.slice(0, e.at) + e.ins + text.slice(e.at + e.del);

// The edit that made `now` out of `was`, for typing the browser did itself; `caret` (after it) settles which of two
// equal letters is the new one.
export function diff(was, now, caret = now.length) {
  let end = 0;
  const tail = Math.min(was.length, now.length, Math.max(0, now.length - caret));
  while (end < tail && was[was.length - 1 - end] === now[now.length - 1 - end]) end++;
  let at = 0;
  const head = Math.min(was.length, now.length) - end;
  while (at < head && was[at] === now[at]) at++;
  return {at, del: was.length - end - at, ins: now.slice(at, now.length - end), caret};
}

const blockBounds = (p, b) => ({open: p.lines[b.open], close: p.lines[b.close], from: p.lines[b.open + 1].at, to: p.lines[b.close - 1].end});

// A line whose Return belongs to the box even where Return sends: a line of code, or a fence about to open a block.
export function takesReturn(p, caret) {
  const l = p.lines[lineAt(p, caret)];
  return l.kind === "code" || opens(p, l, caret);
}
function opens(p, l, caret) {
  if (!l.fence || caret < l.at + l.src.trimEnd().length || !/^\s*```[^`]*$/.test(l.src)) return false;
  const nth = p.fences.indexOf(p.lines.indexOf(l));
  return nth >= 0 && nth % 2 === 0 && p.fences.length % 2 === 1;
}

// Return at the caret. `keep` (Shift held): in code, always one more line.
export function newline(p, caret, keep = false) {
  const i = lineAt(p, caret), l = p.lines[i];
  const plainLine = {at: caret, del: 0, ins: "\n", caret: caret + 1};
  if (opens(p, l, caret)) return {at: l.end, del: 0, ins: "\n\n" + FENCE + (i === p.lines.length - 1 ? "\n" : ""), caret: l.end + 1};
  if (l.kind === "code") {
    const b = l.block, last = i === b.close - 1;
    if (keep || !last || l.src !== "") return plainLine;
    const {open, close} = blockBounds(p, b);
    if (b.close === b.open + 2) return {at: open.at, del: close.end - open.at, ins: "", caret: open.at}; // nothing in it: gone
    const more = b.close < p.lines.length - 1;
    const ins = "\n" + close.src + (more ? "" : "\n");
    return {at: l.at - 1, del: close.end - (l.at - 1), ins, caret: l.at - 1 + ins.length + (more ? 1 : 0)};
  }
  if ((l.kind === "bullet" || l.kind === "number") && caret >= l.body) {
    if (p.text.slice(l.body, l.end).trim() !== "") {
      const up = m => m.replace(/^\d+/, d => String(+d + 1));
      const mark = l.kind === "number" ? up(l.mark) : l.mark, ins = "\n" + l.indent + mark;
      let end = caret, more = "", want = mark;
      if (l.kind === "number") for (const x of p.lines.slice(i + 1)) { // the items after it count on from the new one
        if (x.indent && x.indent.length > l.indent.length) continue; // an item's own items stay as they are
        if (x.kind !== "number" || x.indent !== l.indent || x.mark !== want) break;
        more += p.text.slice(end, x.at) + x.indent + up(x.mark); end = x.body; want = up(want);
      }
      return {at: caret, del: end - caret, ins: ins + more, caret: caret + ins.length};
    }
    const ins = l.indent === "" ? "" : l.indent.replace(/^(\t| {1,2})/, "") + l.mark; // an empty item: one step out, or out of the list
    return {at: l.at, del: l.end - l.at, ins, caret: l.at + ins.length};
  }
  return plainLine;
}

// Backspace with nothing selected, where it means more than the character before; null: an ordinary one.
export function backspace(p, caret) {
  const i = lineAt(p, caret), l = p.lines[i];
  if ((l.kind === "bullet" || l.kind === "number") && caret === l.body) return {at: l.at, del: l.body - l.at, ins: "", caret: l.at};
  if (caret !== l.at || i === 0) return null;
  const prev = p.lines[i - 1];
  if (l.kind === "code" && prev.kind === "open") { // at the start of the code: the block's look goes, its lines stay
    const {open, close, from, to} = blockBounds(p, l.block);
    return {at: open.at, del: close.end - open.at, ins: p.text.slice(from, to), caret: open.at};
  }
  if (prev.kind === "close") { // just under a block: back into it, never into its hidden fence
    const {to} = blockBounds(p, prev.block);
    return l.src === "" ? {at: l.at - 1, del: 1, ins: "", caret: to} : {at: l.at, del: 0, ins: "", caret: to};
  }
  return null;
}

// One press of Delete takes one letter, as he sees it (an emoji whole): the browser would take a hidden mark along.
export function nextLetter(text, at) {
  const rest = text.slice(at, at + 64);
  if (typeof Intl !== "undefined" && Intl.Segmenter) for (const g of new Intl.Segmenter().segment(rest)) return g.segment.length;
  return rest ? String.fromCodePoint(rest.codePointAt(0)).length : 0;
}

// One press of Backspace, the same way.
export function lastLetter(text, at) {
  const before = text.slice(Math.max(0, at - 64), at);
  if (typeof Intl !== "undefined" && Intl.Segmenter) { let n = 0; for (const g of new Intl.Segmenter().segment(before)) n = g.segment.length; return n; }
  const c = [...before].pop();
  return c ? c.length : 0;
}

// What a delete the browser measured takes, less the hidden marks at its edge whose words stay (one Backspace after
// "**bold**." takes the full stop, not the stars).
export function sparing(p, x, y) {
  for (let was = null; was !== x + "," + y;) {
    was = x + "," + y;
    const walk = ns => { for (const n of ns) if (n.k !== "text") { if (x >= n.b - n.m && x < n.b && y > n.b) x = n.b; if (y > n.a && y <= n.a + n.m && x < n.a) y = n.a; walk(n.kids); } };
    for (let i = lineAt(p, x); i <= lineAt(p, y); i++) if (p.lines[i].kind !== "code") walk(p.lines[i].nodes);
  }
  return [x, y];
}

// Words moved from [a, b) to `to`: one edit, so one undo.
export function move(p, a0, b0, to) {
  const [a, b] = widen(p, a0, b0), words = p.text.slice(a, b);
  if (to >= a && to <= b) return null;
  const cut = replace(p, a, b), left = applyEdit(p.text, cut), at = mapAt(to, cut), put = at == null ? cut.at : at;
  return diff(p.text, left.slice(0, put) + words + left.slice(put), put + words.length);
}

// A caret in a bullet's hidden mark is at its first word.
export const seen = (p, at) => { const l = p.lines[lineAt(p, at)]; return l.kind === "bullet" && at < l.body ? l.body : at; };

// Delete forward, where it means more than the letter after.
export function deleteForward(p, caret) {
  const i = lineAt(p, caret), l = p.lines[i], next = p.lines[i + 1];
  if (caret !== l.end || !next) return null;
  if (next.kind === "close") return {at: caret, del: 0, ins: "", caret};
  if (next.kind === "open") return l.src === "" ? {at: l.at, del: 1, ins: "", caret: blockBounds(p, next.block).from - 1} : {at: caret, del: 0, ins: "", caret};
  if (next.kind === "bullet" || next.kind === "number") return {at: caret, del: next.body - caret, ins: "", caret};
  return null;
}

// The first and last places a caret can be seen at.
const visible = p => {
  const a = p.lines[0], z = p.lines[p.lines.length - 1];
  return [a.kind === "open" ? p.lines[1].at : a.kind === "bullet" ? a.body : 0, z.kind === "close" ? p.lines[p.lines.length - 2].end : z.end];
};

// A selection as he means it: hidden marks go with the words they are around.
export function widen(p, a, b, deleting = true) {
  if (a >= b) return [a, b];
  const [first, last] = visible(p);
  // (a word put in the place of a bullet's only words, as dictation does, leaves the bullet)
  if (a <= first && b >= last && (deleting || a < first || p.lines.length > 1)) return [0, p.text.length];
  let [x, y] = [a, b];
  const walk = ns => {
    for (const n of ns) {
      if (n.k === "text" || n.b <= a || n.a >= b) continue;
      const from = n.a + n.m, to = n.b - n.m;
      if (a <= from && b >= to && (deleting || a < from || b > to)) { x = Math.min(x, n.a); y = Math.max(y, n.b); } else walk(n.kids);
    }
  };
  for (let i = lineAt(p, a); i <= lineAt(p, b); i++) if (p.lines[i].kind !== "code") walk(p.lines[i].nodes);
  for (const k of p.blocks) {
    const {open, close, from, to} = blockBounds(p, k);
    if (a <= from && b >= to && (a < from || b > to)) { x = Math.min(x, open.at); y = Math.max(y, close.end); }
  }
  return [x, y];
}

// The selection replaced by `ins`. A cut that takes one fence of a block and not the other puts it back at the seam, so
// code stays code and the words around it stay words.
export function replace(p, a0, b0, ins = "") {
  let [a, b] = widen(p, a0, b0, ins === "");
  const caret = a + ins.length, gone = p.text.slice(a, b);
  if (!gone.includes("\n")) return {at: a, del: b - a, ins, caret};
  const hit = p.lines.filter(l => (l.kind === "open" || l.kind === "close") && l.at < b && l.end >= a);
  if (hit.length % 2 === 0) return {at: a, del: b - a, ins, caret};
  const first = p.lines[lineAt(p, a)], last = p.lines[lineAt(p, b)];
  if (first.kind === "code") return {at: a, del: b - a, ins: ins + "\n" + p.lines[first.block.close].src + (b === last.end ? "" : "\n"), caret};
  if (last.kind === "code") {
    const {close, to} = blockBounds(p, last.block);
    if (b === to) return {at: a, del: close.end - a, ins, caret};
    return {at: a, del: b - a, ins: ins + (a === first.at && ins === "" ? "" : "\n") + p.lines[last.block.open].src + "\n", caret};
  }
  return {at: a, del: b - a, ins, caret};
}

// Text pasted at [a, b) made a code block of its own: every line and space kept.
export function wrapCode(text, a, b) {
  const body = text.slice(a, b).replace(/\n$/, "");
  const lead = a === 0 || text[a - 1] === "\n" ? "" : "\n", tail = text[b] === "\n" ? "" : "\n";
  const ins = lead + FENCE + "\n" + body + "\n" + FENCE + tail;
  return {at: a, del: b - a, ins, caret: a + ins.length + (tail === "" ? 1 : 0)};
}

// Is a pasted text worth the offer? More than one line, or one that looks like code or a command.
export const codeLike = t => t.trim() !== "" && !t.split("\n").some(isFence) && (/\n./.test(t.trimStart()) || /^\s|^[$%#>] |[;{}]\s*$| {3}|\t/.test(t));

// An arrow key at a block's edge with no line beyond it: the line it goes to. Null: the browser's own move.
export function leaveCode(p, caret, down) {
  const l = p.lines[lineAt(p, caret)];
  if (l.kind !== "code") return null;
  const {open, close} = blockBounds(p, l.block);
  if (down) return l === p.lines[l.block.close - 1] && close.end === p.text.length ? {at: close.end, del: 0, ins: "\n", caret: close.end + 1} : null;
  return l === p.lines[l.block.open + 1] && open.at === 0 ? {at: 0, del: 0, ins: "\n", caret: 0} : null;
}

// How a line is drawn: {cls, nest, info, kids}, kids a tree of strings and {cls, a, b, kids}. Its strings joined are the
// line's own text; `shape` is the same as one string, to compare with what is on the page.
export function view(p, i) {
  const l = p.lines[i], t = p.text, kids = [];
  let cls = "ln";
  const node = n => n.k === "text" ? t.slice(n.a, n.b) : {cls: "fmt " + n.k, a: n.a, b: n.b, kids: [{cls: "mk", kids: [t.slice(n.a, n.a + n.m)]}, ...n.kids.map(node), {cls: "mk", kids: [t.slice(n.b - n.m, n.b)]}]};
  if (l.kind === "open" || l.kind === "close") cls += " fence";
  else if (l.kind === "code") cls += " code" + (p.lines[i - 1].kind === "open" ? " first" : "") + (p.lines[i + 1].kind === "close" ? " last" : "");
  else if (l.kind === "bullet") { cls += " bullet"; kids.push({cls: "mk hid", kids: [t.slice(l.at, l.body)]}); }
  else if (l.kind === "number") { cls += " number"; kids.push({cls: "num", kids: [t.slice(l.at, l.body)]}); }
  for (const n of l.nodes) kids.push(node(n));
  return {cls, nest: l.kind === "bullet" ? Math.min(l.nest, 6) : 0, info: / first/.test(cls) ? l.block.info : "", kids};
}
export const shape = v => v.cls + "|" + v.nest + "|" + v.info + "|" + shapeKids(v.kids);
export const shapeKids = kids => kids.map(k => typeof k === "string" ? k : "\u0001" + k.cls + "\u0002" + shapeKids(k.kids) + "\u0003").join("");

// ---- a message that was sent (Component.OwnWords)

// Lines pasted from a terminal or a diff hold stars and dashes that are no marks: a prompt, columns set apart with
// spaces, a diff's - and + lines, `git branch`. `ls`: the lines between two blank ones.
const PASTED = /^\s*[$%] \S|^\S+@\S+.*[$%#] |\S.*(?: {3}|\t)|^(?:@@ |\+\+\+ |--- \S|diff --git )/;
const pasted = ls => ls.some(l => PASTED.test(l)) || ls.some(l => l.startsWith("- ")) && ls.some(l => l.startsWith("+ ")) ||
  ls.length > 1 && ls.every(l => /^[*+ ] \S+$/.test(l)) && ls.some(l => l[0] === " ");
const CRON = /^\s*\*(?: [\d*/,-]+){4}(?: |$)/;

// The text as its bubble draws it, by the box's own rules, in rows: words (lines of text, their line ends in them), a
// list's lines, a code block. Every mark is kept in its row, to be hidden and still copied: joined, a row's strings are
// the text again. Stays as typed: what is `pasted`, a list's mark with no words after it, a block whose last fence has words.
export function sentWith(make, text) {
  const p = parse(normal(text)), t = p.text, n = p.lines.length, rows = [];
  let words = [], list = [], said = "";
  const flat = () => { if (said !== "") words.push(make.text(said)); said = ""; };
  const shut = () => { flat(); if (words.length) rows.push(make.words(words)); if (list.length) rows.push(make.list(list)); words = []; list = []; };
  const node = x => x.k === "text" ? make.text(t.slice(x.a, x.b)) : make.look(x.k)(t.slice(x.a, x.a + x.m))(x.kids.map(node));
  const raw = new Set();
  for (let i = 0; i < n; i++) {
    let z = i;
    while (z < n && !p.lines[z].block && p.lines[z].src.trim() !== "") z++;
    if (z > i && pasted(p.lines.slice(i, z).map(l => l.src))) for (let k = i; k < z; k++) raw.add(k);
    if (z > i) i = z - 1;
  }
  for (let i = 0; i < n; i++) {
    const l = p.lines[i], end = i < n - 1 ? "\n" : "";
    if (l.kind === "open" && p.lines[l.block.close].src.trim() === FENCE) {
      const {close, info} = l.block;
      shut();
      rows.push(make.block({info, open: l.src, body: p.lines.slice(i + 1, close).map(x => x.src).join("\n"), close: p.lines[close].src, end: close < n - 1 ? "\n" : ""}));
      i = close;
    } else if ((l.kind === "bullet" || l.kind === "number") && !raw.has(i) && t.slice(l.body, l.end).trim() !== "" && !CRON.test(l.src)) {
      if (!list.length) shut();
      list.push({bullet: l.kind === "bullet", nest: l.kind === "bullet" ? Math.min(l.nest, 6) : 0, mark: t.slice(l.at, l.body), words: l.nodes.map(node), end});
    } else {
      if (list.length) shut();
      if (l.block || l.fence || raw.has(i) || l.kind !== "text") said += l.src;
      else for (const x of l.nodes) if (x.k === "text") said += t.slice(x.a, x.b); else { flat(); words.push(node(x)); }
      said += end;
    }
  }
  shut();
  return rows;
}
export const sentImpl = make => text => sentWith(make, text);

// Undo and redo: whole states ({text, a, b, plain}), one typing run a step (`gap`: a pause this long, in ms, ends one).
// `group` null: a step of its own.
export function createHistory(max = 300, gap = 1000) {
  let list = [], i = -1, group = null, when = 0;
  return {
    reset(s) { list = [s]; i = 0; group = null; },
    stop() { group = null; },
    caret(a, b) { if (list[i]) list[i] = {...list[i], a, b}; }, // where he was before the next edit: undo puts him back there
    push(s, g = null, now = 0) { // true: a step of its own
      list.length = i + 1;
      const joins = g !== null && g === group && now - when < gap;
      if (joins) list[i] = s;
      else { list.push(s); if (list.length > max) list.shift(); i = list.length - 1; }
      group = g; when = now;
      return !joins;
    },
    undo() { group = null; return i > 0 ? list[--i] : null; },
    redo() { group = null; return i < list.length - 1 ? list[++i] : null; },
  };
}

// What an iPad's keyboard makes of quotes and dashes, back to the characters code is written with.
const TYPED = {"\u201c": "\"", "\u201d": "\"", "\u2018": "'", "\u2019": "'", "\u2014": "--", "\u2026": "..."};
export const straight = t => t.replace(/[\u201c\u201d\u2018\u2019\u2014\u2026]/g, c => TYPED[c]);

export const rules = {straight, lastLetter, sparing, move, nextLetter, seen, normal, parse, lineAt, looks, mapAt, mapSet, applyEdit, diff, takesReturn, newline, backspace, deleteForward, widen, replace, wrapCode, codeLike, leaveCode, view, shape, shapeKids, createHistory};

export const pieces = text => {
  const p = parse(normal(text)), out = [];
  const walk = ns => { for (const n of ns) if (n.k !== "text") { out.push({look: n.k, text: text.slice(n.a + n.m, n.b - n.m)}); walk(n.kids); } };
  p.lines.forEach((l, i) => {
    if (l.kind === "open") out.push({look: "block", text: p.lines.slice(i + 1, l.block.close).map(x => x.src).join("\n")});
    if (l.kind === "bullet" || l.kind === "number") out.push({look: l.kind, text: text.slice(l.body, l.end)});
    if (l.kind !== "code") walk(l.nodes);
  });
  return out;
};
