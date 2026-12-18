// tools/stories-format.mjs: the one module that reads and writes a story's text (docs/stories.md,
// docs/plans/2026-12-16-stories.md sections 3 to 5). Pure: no file, no network, no process. tools/stories.mjs (the CLI)
// imports it, and so will the poll that feeds the board.
//
// A story is one issue with the label `story`. Its body:
//   ## Why                    one to three sentences
//   ## Acceptance criteria    - [ ] AC1: one behaviour someone can check
//   ## Notes                  optional
//   ## Blocked by             optional, the fallback only: owner/repo#12, owner/repo#15
// A criterion's id (AC1, AC2, ...) is written in its line, is never reused and never changes: a new one takes the highest
// id plus one, a dropped one stays as `- [x] ~~AC3: text~~ (dropped)`.
// The order is one issue with the label `story-order`: a list, one story reference per line, top first.
//
// What the parser accepts, because people edit issues on the website: CRLF line endings, `* [ ]` and `- [X]`, any
// heading case, a criterion with no id (flagged, given an id at the next write). It ignores a heading inside a code
// fence, indented boxes and boxes outside the criteria section. An unknown heading is kept and shown as text.
// Every write changes only the lines it was asked to change; every other byte of the body stays.

export const STORY_LABEL = "story";
export const ORDER_LABEL = "story-order";
export const WAIT_OWNER_LABEL = "waits-on-owner"; // only the owner can move this story: the queue never lists it (#1394)
export const TITLE_MAX = 80;
export const CRITERION_MAX = 200;
export const CRITERIA_MAX = 12;
export const CRITERIA_SPLIT = 8; // more live criteria than this: "consider splitting"
export const DONE_DAYS = 14;
// What a snapshot for the board carries at most (section 8); a longer text is cut with an ellipsis and `cut: true`.
export const CAPS = {title: 200, why: 1000, criterion: 300, criteria: 20, blockers: 20, notes: 1000, other: 3, otherText: 1000};

const NAME = "[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}";
export const REPO_RX = new RegExp("^" + NAME + "/" + NAME + "$");
const REF_RX = new RegExp("^(?:(" + NAME + "/" + NAME + "))?#([1-9][0-9]{0,8})$");
const URL_RX = new RegExp("^https://github\\.com/(" + NAME + "/" + NAME + ")/issues/([1-9][0-9]{0,8})(?:[?#].*)?$");
const REFS_IN_TEXT = new RegExp("(?<![\\w./-])(" + NAME + "/" + NAME + ")#([1-9][0-9]{0,8})(?![0-9])", "g");

export class StoryError extends Error {}
const fail = msg => { throw new StoryError(msg); };

// ---- references ----
// "owner/repo#12", "#12" (in defaultRepo) or an issue's URL → {repo, number}; anything else → null.
export function parseRef(text, defaultRepo = "") {
  const s = String(text == null ? "" : text).trim();
  let m = REF_RX.exec(s);
  if (m) { const repo = m[1] || defaultRepo; return repo && REPO_RX.test(repo) && !repo.includes("..") ? {repo, number: +m[2]} : null; }
  m = URL_RX.exec(s);
  return m && !m[1].includes("..") ? {repo: m[1], number: +m[2]} : null;
}
export const refText = r => r.repo + "#" + r.number;
export const refKey = r => refText(r).toLowerCase(); // GitHub's owner and repo names do not tell case apart
export const sameRef = (a, b) => refKey(a) === refKey(b);
// Every owner/repo#n written in a text, each once.
export function refsIn(text) {
  const seen = new Map();
  for (const m of String(text || "").matchAll(REFS_IN_TEXT)) { const r = {repo: m[1], number: +m[2]}; if (!seen.has(refKey(r))) seen.set(refKey(r), r); }
  return [...seen.values()];
}

// ---- trust ----
// On a public repo anyone can open an issue or comment. Trusted: the author is the owner, a member of the owning
// organisation or a collaborator.
export const trusted = association => ["OWNER", "MEMBER", "COLLABORATOR"].includes(String(association || "").toUpperCase());

// A title or a branch name from the forge, as one printable line.
const CONTROL = new RegExp("[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029]+", "g");
export const oneLine = (text, max = 200) => { const s = String(text == null ? "" : text).replace(CONTROL, " ").trim(); return s.length > max ? s.slice(0, max - 1) + "\u2026" : s; };
export function cap(text, max) { const s = String(text == null ? "" : text); return s.length > max ? {text: s.slice(0, max - 1) + "…", cut: true} : {text: s, cut: false}; }

// ---- the body ----
const KNOWN = ["why", "acceptance criteria", "notes", "blocked by"];
const HEADINGS = {"why": "## Why", "acceptance criteria": "## Acceptance criteria", "notes": "## Notes", "blocked by": "## Blocked by"};
const BOX_RX = /^([-*])([ \t]+)\[([ xX])\]([ \t]+)(.*)$/;
const eolOf = body => /\r\n/.test(body) ? "\r\n" : "\n";
const splitLines = body => String(body == null ? "" : body).split(/\r?\n/);

// The body as lines and sections. A section: {name (lower case), heading (as written), at (its heading's line), from,
// to (its text's lines, to exclusive)}. Lines inside a code fence are marked, and hold no heading.
function layout(body) {
  const lines = splitLines(body), fenced = [], sections = [];
  let fence = "";
  lines.forEach((line, i) => {
    const f = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) { fenced[i] = true; if (f && f[1][0] === fence[0] && f[1].length >= fence.length && !line.replace(/^ {0,3}[`~]+/, "").trim()) fence = ""; return; }
    if (f) { fence = f[1]; fenced[i] = true; return; }
    const h = /^##[ \t]+(.*?)[ \t]*#*[ \t]*$/.exec(line);
    if (h && h[1]) sections.push({name: h[1].toLowerCase().replace(/\s+/g, " ").replace(/:$/, ""), heading: h[1], at: i});
  });
  sections.forEach((s, i) => { s.from = s.at + 1; s.to = i + 1 < sections.length ? sections[i + 1].at : lines.length; });
  // the first of each known heading is the section; a second one is an unknown heading like any other
  const seen = new Set();
  for (const s of sections) { s.known = KNOWN.includes(s.name) && !seen.has(s.name); seen.add(s.name); }
  return {lines, fenced, sections, find: name => sections.find(s => s.known && s.name === name) || null};
}
const textOf = (lay, s) => s ? lay.lines.slice(s.from, s.to).join("\n").trim() : "";

function criterionOf(line, at) {
  const m = BOX_RX.exec(line);
  if (!m) return null;
  let text = m[5].trim(), dropped = false;
  const d = /^~~(.*)~~\s*\(dropped\)\s*$/i.exec(text);
  if (d) { dropped = true; text = d[1].trim(); }
  const id = /^AC([1-9][0-9]{0,3})[ \t]*:[ \t]*(.*)$/i.exec(text);
  return {id: id ? "AC" + +id[1] : null, text: id ? id[2].trim() : text, done: m[3] !== " ", dropped, line: at};
}

// A story's body → {why, criteria: [{id, text, done, dropped, line}], notes, blockedBy: [reference text], other:
// [{heading, text}], flags}. flags: "no-why", "no-criteria" (no section, or no live criterion), "no-id" (a criterion
// without an id), "same-id" (an id written twice). format: a story the gate cannot pass as it stands. Nothing is ever
// dropped: a body with none of the headings parses to empty parts and both flags.
export function parseStory(body, repo = "") {
  const lay = layout(body);
  const why = textOf(lay, lay.find("why")), notes = textOf(lay, lay.find("notes"));
  const ac = lay.find("acceptance criteria"), criteria = [];
  if (ac) for (let i = ac.from; i < ac.to; i++) { if (lay.fenced[i]) continue; const c = criterionOf(lay.lines[i], i); if (c) criteria.push(c); }
  const by = lay.find("blocked by"), blockedBy = [];
  if (by) for (const word of textOf(lay, by).split(/[\s,;]+/)) {
    const r = parseRef(word.replace(/^[-*(]+|[).]+$/g, ""), repo);
    if (r && !blockedBy.some(b => sameRef(b, r))) blockedBy.push(r);
  }
  const other = lay.sections.filter(s => !s.known).map(s => ({heading: s.heading, text: textOf(lay, s)}));
  const flags = [], ids = criteria.filter(c => c.id).map(c => c.id);
  if (!why) flags.push("no-why");
  if (!criteria.some(c => !c.dropped)) flags.push("no-criteria");
  if (criteria.some(c => !c.id)) flags.push("no-id");
  if (new Set(ids).size !== ids.length) flags.push("same-id");
  return {why, criteria, notes, blockedBy: blockedBy.map(refText), other, flags, format: flags.includes("no-criteria") || flags.includes("same-id")};
}
export const liveCriteria = parsed => parsed.criteria.filter(c => !c.dropped);

// ---- whose move a criterion is (#1421, to-do #1539) ----
// A criterion only the owner can meet ends with the marker "(owner)" (`new --ac-owner`, `update --ac-add-owner`; "(you)"
// is read the same). A criterion written before the marker, or by hand, is the owner's when its text says so: tried or
// checked on his device, in TestFlight or the App Store, his say-so. His name is never written here: `owners` (regexes,
// tools/public-words.mjs ownerNamesLoad) turns it into "the owner" first.
export const OWNER_MARK = "(owner)";
const OWNER_MARK_RX = /\((?:owner|you)\)\s*$/i;
export const OWNER_ONLY_AC = /\btried\b|\bon (?:an?|the|one|his)?\s*(?:real\s+)?(?:i(?:phone|pad)|android (?:phone|tablet)|phone|tablet|device|windows pc)\b|\btestflight\b|\bapp store\b|\bthe owner\b|\bneeds? (?:the )?owner\b/i;
export const ownerMarked = text => OWNER_MARK_RX.test(String(text == null ? "" : text));
export const withOwnerMark = text => { const t = String(text == null ? "" : text).trim(); return !t || ownerMarked(t) ? t : t + " " + OWNER_MARK; };
const ownerText = (t, owners) => (owners || []).reduce((x, re) => x.replace(new RegExp(re.source, "gi"), "the owner"), String(t == null ? "" : t));
export const ownerOnly = (text, owners = []) => ownerMarked(text) || OWNER_ONLY_AC.test(ownerText(text, owners));
// The open criteria Claude can meet: not ticked, not dropped, not the owner's.
export const claudeOpen = (criteria, owners = []) => (Array.isArray(criteria) ? criteria : []).filter(c => c && !c.done && !c.dropped && !ownerOnly(c.text, owners));
export const normalId = id => { const m = /^AC([1-9][0-9]{0,3})$/i.exec(String(id || "").trim()); return m ? "AC" + +m[1] : null; };

// ---- the rules on a write ----
export function checkTitle(title) {
  const t = String(title == null ? "" : title);
  if (!t.trim()) fail("a story needs a title: the outcome, in the user's words");
  if (/[\r\n]/.test(t)) fail("a title is one line");
  if (t.trim().length > TITLE_MAX) fail(`a title is at most ${TITLE_MAX} characters (this one has ${t.trim().length})`);
  if (/^\s*(?:[A-Z][A-Z0-9]+-\d+|#\d+)\b/.test(t)) fail("a title carries no ticket prefix: say the outcome");
  return t.trim();
}
export function checkWhy(why) {
  const w = String(why == null ? "" : why).trim();
  if (!w) fail("a story needs a why: who asked, what hurts today, what is better after");
  if (/^##[ \t]/m.test(w)) fail("the why holds no ## heading");
  return w;
}
export function checkCriterion(text) {
  const c = String(text == null ? "" : text).trim().replace(/^[-*]\s+\[[ xX]\]\s+/, "").replace(/^AC\d+\s*:\s*/i, "");
  if (!c) fail("a criterion is one behaviour someone can check; this one is empty");
  if (/[\r\n]/.test(c)) fail("a criterion is one line: " + JSON.stringify(c.slice(0, 60)));
  if (c.length > CRITERION_MAX) fail(`a criterion is at most ${CRITERION_MAX} characters (this one has ${c.length}): ${c.slice(0, 60)}...`);
  if (/~~/.test(c)) fail("a criterion holds no ~~ (that marks a dropped one)");
  return c;
}
export function checkCount(live) {
  if (live < 1) fail("a story needs at least one acceptance criterion");
  if (live > CRITERIA_MAX) fail(`a story has at most ${CRITERIA_MAX} live criteria (this would be ${live}): split it`);
  return live > CRITERIA_SPLIT ? `${live} criteria: consider splitting the story` : "";
}
const sectionText = (what, text) => { const t = String(text == null ? "" : text).trim(); if (/^##[ \t]/m.test(t)) fail(what + " hold no ## heading"); return t; };

// A new story's body. → {body, warning}
export function buildStory({why, criteria, notes = "", blockedBy = []}) {
  const w = checkWhy(why), cs = (criteria || []).map(checkCriterion);
  const warning = checkCount(cs.length);
  const out = ["## Why", w, "", "## Acceptance criteria", ...cs.map((c, i) => `- [ ] AC${i + 1}: ${c}`)];
  const n = sectionText("the notes", notes);
  if (n) out.push("", "## Notes", n);
  if (blockedBy.length) out.push("", "## Blocked by", blockedBy.join(", "));
  return {body: out.join("\n") + "\n", warning};
}

// ---- rewriting one part of a body ----
// The section's text becomes `text` (empty: the section and its heading go). A section the body lacks is added in the
// format's order: before the first known section that comes after it, else at the end.
export function setSection(body, name, text) {
  if (!KNOWN.includes(name)) fail("no such section: " + name);
  const lay = layout(body), eol = eolOf(body), s = lay.find(name), lines = lay.lines.slice();
  const t = String(text == null ? "" : text).trim(), fresh = t ? t.split(/\r?\n/) : [];
  if (s) {
    if (!t) {
      lines.splice(s.at, s.to - s.at);
      if (s.at < lines.length) return lines.join(eol);
      while (lines.length && !lines[lines.length - 1].trim()) lines.pop(); // it was the last section
      return lines.length ? lines.join(eol) + eol : "";
    }
    let end = s.to; while (end > s.from && !lines[end - 1].trim()) end--; // the blank lines before the next heading stay
    lines.splice(s.from, end - s.from, ...fresh);
    return lines.join(eol);
  }
  if (!t) return String(body == null ? "" : body);
  const after = KNOWN.slice(KNOWN.indexOf(name) + 1).map(n => lay.find(n)).find(Boolean);
  if (after) { lines.splice(after.at, 0, HEADINGS[name], ...fresh, ""); return lines.join(eol); }
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  return [...lines, ...(lines.length ? [""] : []), HEADINGS[name], ...fresh].join(eol) + eol;
}
export const setWhy = (body, why) => setSection(body, "why", checkWhy(why));
export const setNotes = (body, notes) => setSection(body, "notes", sectionText("the notes", notes));
export const setBlockedBy = (body, refs) => setSection(body, "blocked by", refs.join(", "));

const boxLine = (m, mark, text) => `${m[1]}${m[2]}[${mark}]${m[4]}${text}`;
// Criteria written with no id get one now (the highest id plus one, top to bottom). → {lines, given: [{id, text}]}
function withIds(lay) {
  const ac = lay.find("acceptance criteria"), lines = lay.lines.slice(), given = [];
  if (!ac) return {lines, given, ac};
  const all = [];
  for (let i = ac.from; i < ac.to; i++) { if (lay.fenced[i]) continue; const c = criterionOf(lines[i], i); if (c) all.push(c); }
  let top = Math.max(0, ...all.filter(c => c.id).map(c => +c.id.slice(2)));
  for (const c of all.filter(c => !c.id)) {
    c.id = "AC" + ++top;
    const m = BOX_RX.exec(lines[c.line]);
    lines[c.line] = boxLine(m, m[3], c.dropped ? `~~${c.id}: ${c.text}~~ (dropped)` : `${c.id}: ${c.text}`);
    given.push({id: c.id, text: c.text});
  }
  return {lines, given, ac, all, top};
}
function one(w, id) {
  const want = normalId(id) || fail("a criterion is named by its id (AC1, AC2, ...), not " + JSON.stringify(id));
  const hits = (w.all || []).filter(c => c.id === want);
  if (!hits.length) fail("no criterion " + want + " in this story");
  if (hits.length > 1) fail(want + " is written twice in this story: fix the issue by hand first");
  return hits[0];
}
// Each → {body, given, ...}. given: the ids this write handed to criteria that had none.
export function tickCriterion(body, id, done) {
  const w = withIds(layout(body)), c = one(w, id);
  if (c.dropped) fail(c.id + " was dropped");
  const m = BOX_RX.exec(w.lines[c.line]);
  w.lines[c.line] = boxLine(m, done ? "x" : " ", m[5]);
  return {body: w.lines.join(eolOf(body)), given: w.given, id: c.id, text: c.text, was: c.done};
}
export function addCriterion(body, text) {
  const t = checkCriterion(text), lay = layout(body), w = withIds(lay), eol = eolOf(body);
  if (!w.ac) {
    const withSection = setSection(body, "acceptance criteria", `- [ ] AC1: ${t}`);
    return {body: withSection, given: [], id: "AC1", warning: ""};
  }
  const warning = checkCount(w.all.filter(c => !c.dropped).length + 1);
  const id = "AC" + (w.top + 1);
  let at = w.all.length ? w.all[w.all.length - 1].line + 1 : w.ac.from;
  if (!w.all.length) { let end = w.ac.to; while (end > w.ac.from && !w.lines[end - 1].trim()) end--; at = end; }
  w.lines.splice(at, 0, `- [ ] ${id}: ${t}`);
  if (at === w.lines.length - 1 && w.lines.length > 1) w.lines.push(""); // the body's last line: keep its end of line
  return {body: w.lines.join(eol), given: w.given, id, warning};
}
export function editCriterion(body, id, text) {
  const t = checkCriterion(text), w = withIds(layout(body)), c = one(w, id);
  if (c.dropped) fail(c.id + " was dropped; add a new criterion instead");
  const m = BOX_RX.exec(w.lines[c.line]);
  w.lines[c.line] = boxLine(m, m[3], `${c.id}: ${t}`);
  return {body: w.lines.join(eolOf(body)), given: w.given, id: c.id, was: c.text};
}
export function dropCriterion(body, id) {
  const w = withIds(layout(body)), c = one(w, id);
  if (c.dropped) fail(c.id + " is already dropped");
  checkCount(w.all.filter(x => !x.dropped).length - 1);
  const m = BOX_RX.exec(w.lines[c.line]);
  w.lines[c.line] = boxLine(m, "x", `~~${c.id}: ${c.text}~~ (dropped)`);
  return {body: w.lines.join(eolOf(body)), given: w.given, id: c.id, was: c.text};
}

// ---- proof ----
// A proof comment's first line is "AC2 met: <proof>"; an untick leaves "AC2 unticked: <why>". A tick alone is not
// proof (anyone with write access can click a box), so a ticked criterion counts only with a "met" comment for its id
// from a trusted author that is newer than its last "unticked" one. comments: [{body, createdAt, association}], any order.
export const proofLine = (id, proof) => `${id} met: ${oneLine(proof, 1000)}`;
export const untickLine = (id, why) => `${id} unticked${why ? ": " + oneLine(why, 1000) : ""}`;
export function proofs(comments) {
  const out = {};
  const sorted = (comments || []).filter(c => c && trusted(c.association)).slice().sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  for (const c of sorted) {
    const m = /^AC([1-9][0-9]{0,3}) (met|unticked)\b:?[ \t]*(.*)$/.exec(splitLines(c.body)[0].trim());
    if (!m) continue;
    const id = "AC" + +m[1];
    if (m[2] === "met" && m[3].trim()) out[id] = {proof: m[3].trim(), at: c.createdAt}; else delete out[id];
  }
  return out;
}
// → {ok, open: [ids], unproven: [ids ticked without proof], format}
export function gate(parsed, comments) {
  const p = proofs(comments), live = liveCriteria(parsed);
  const open = live.filter(c => !c.done).map(c => c.id || "(no id)");
  const unproven = live.filter(c => c.done && !(c.id && p[c.id])).map(c => c.id || "(no id)");
  return {ok: !parsed.format && !open.length && !unproven.length, open, unproven, format: parsed.format};
}

// ---- comments that are questions (to-do 876) ----
// A trusted author's comment on a story or on the order issue is a question for Claude: the poll hands it to the bridge,
// which shows it in chat, and Claude's answer is posted back under it. Everything Claude and its tools post goes out on
// the owner's own `gh` login, so it is told apart by its text: every comment this repo's code writes ends with
// CLAUDE_MARK, a hidden HTML comment (GitHub does not show it), through claudeMarked (to-do 906). A comment with the
// mark is never a question. Older ones are told apart as before: an answer starts with CLAUDE_COMMENT, and the CLI's
// own notes (a proof line, an untick, a criteria change, a "not planned" reason) by their first words.
export const CLAUDE_MARK = "<!-- roundhouse:claude -->";
export const CLAUDE_COMMENT = "(Claude";
export const COMMENT_MAX = 4000;
export const claudeMarked = text => { const s = String(text == null ? "" : text).trimEnd(); return s.includes(CLAUDE_MARK) ? s : s + "\n\n" + CLAUDE_MARK; };
export const claudeComment = text => claudeMarked(CLAUDE_COMMENT + ") " + String(text == null ? "" : text).trim());
const TOOL_COMMENT = /^(?:AC[1-9][0-9]{0,3} (?:met|unticked)\b|Criteria changed:|Not planned:)/;
export function isQuestion(body) {
  const s = String(body == null ? "" : body).trim();
  return !!s && !s.includes(CLAUDE_MARK) && !s.startsWith(CLAUDE_COMMENT) && !TOOL_COMMENT.test(s);
}

// ---- the finished record (story #173) ----
// The story, not the pull request, is where the finished record lives: when a story closes, one summary comment says what
// changed, each criterion with its proof, the pull requests and commits, the screenshots and what was not done. It carries
// SUMMARY_MARK, so a second run edits it instead of adding another.
export const SUMMARY_MARK = "<!-- roundhouse:story-summary -->";
export const SUMMARY_MAX = 60000; // GitHub's limit is 65,536
// The comment that is a story's summary: the mark, from a trusted author or the CI's bot (the workflow posts it as
// github-actions). Anyone else's comment with the mark is ignored.
export const BOT_LOGINS = ["github-actions", "github-actions[bot]"];
export const isSummary = c => !!c && String(c.body || "").includes(SUMMARY_MARK) && (trusted(c.association) || BOT_LOGINS.includes(String(c.login || "")));

// The issues a pull request's text closes on merge: GitHub's keywords (close, closes, closed, fix, fixes, fixed, resolve,
// resolves, resolved), each followed by #n, owner/repo#n or an issue's URL. "Part of #n" is never a close. → [{repo, number}]
const CLOSE_RX = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\b:?[ \t]+((?:https:\/\/github\.com\/[^\s/]+\/[^\s/]+\/issues\/\d+)|(?:[A-Za-z0-9_][A-Za-z0-9_.-]*\/[A-Za-z0-9_][A-Za-z0-9_.-]*)?#\d+)/gi;
export function closingRefs(text, repo) {
  const out = [];
  for (const m of String(text || "").matchAll(CLOSE_RX)) {
    const r = parseRef(m[1], repo);
    if (r && !out.some(x => sameRef(x, r))) out.push(r);
  }
  return out;
}

// Images a text links or names: a Markdown image, an <img src>, a link or a path ending .png/.jpg/.jpeg/.gif/.webp.
const IMAGE_RXS = [/!\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g, /<img\b[^>]*\bsrc=["']([^"']+)["']/gi, /((?:https?:\/\/[^\s<>()"'`]+|[\w.~/-]+)\.(?:png|jpe?g|gif|webp))(?![\w/])/gi];
export function imagesIn(text) {
  const out = [];
  for (const rx of IMAGE_RXS) for (const m of String(text || "").matchAll(rx)) { const u = m[1].replace(/[.,;:]+$/, ""); if (!out.includes(u)) out.push(u); }
  return out;
}

// A pull request's body → its first paragraph of prose, as one line (headings, HTML comments and the closing line skipped).
export function firstParagraph(body, max = 400) {
  const lines = String(body || "").replace(/<!--[\s\S]*?-->/g, "").split(/\r?\n/), got = [];
  for (const raw of lines) {
    const l = raw.trim();
    if (!l) { if (got.length) break; continue; }
    if (/^#{1,6}\s/.test(l) || /^(?:closes|fixes|resolves|part of)\b/i.test(l) || /^🤖/.test(l) || /^https:\/\/claude\.ai\//.test(l)) { if (got.length) break; continue; }
    got.push(l.replace(/^[-*]\s+/, ""));
  }
  return oneLine(got.join(" "), max);
}

// The summary's text. story: {ref, title, open, reason ("COMPLETED" | "NOT_PLANNED" | ""), closedAt}; parsed: parseStory's;
// comments: [{body, createdAt, association, login}]; prs: [{number, url, title, state, merged, body, mergeCommit,
// commits: [{oid, headline}], totalCommits, part}] (trusted authors only); closing: "completed" | "not planned" when
// the summary is written just before the close; notDone: [text] the caller adds.
// A line someone added to "Not done" (summary --not-done): kept when the summary is written again without one.
const NOTE = "Note: ";
export const summaryNotes = body => [...String(body || "").matchAll(/^- Note: (.+)$/gm)].map(m => m[1].trim());
export function buildSummary({story, parsed, comments = [], prs = [], closing = "", notDone = []}) {
  const p = proofs(comments), out = ["## Summary"];
  const how = closing || (story.open ? "" : story.reason === "NOT_PLANNED" ? "not planned" : "completed");
  out.push(how ? `Closed as ${how}${story.closedAt && !closing ? " (" + String(story.closedAt).slice(0, 10) + ")" : ""}.` : "Still open.");
  out.push("", "### What changed");
  const merged = prs.filter(x => x.merged), shown = merged.length ? merged : prs;
  if (!shown.length) out.push("No pull request is linked to this story.");
  for (const x of shown) {
    const what = firstParagraph(x.body);
    out.push(`- #${x.number} ${oneLine(x.title, 200)} (${x.merged ? "merged" : String(x.state || "").toLowerCase()}${x.part ? ", part of this story" : ""})${what ? ": " + what : ""}`);
  }
  out.push("", "### Criteria");
  const notMet = [];
  for (const c of parsed.criteria) {
    const id = c.id || "(no id)";
    if (c.dropped) { out.push(`- ~~${id}: ${c.text}~~ (dropped)`); continue; }
    const proof = c.done && c.id && p[c.id] ? p[c.id].proof : "";
    out.push(`- [${proof ? "x" : " "}] ${id}: ${c.text}`, `  ${proof ? "Proof: " + proof : c.done ? "Ticked without proof." : "Not met."}`);
    if (!proof) notMet.push(`${id}: ${c.text} (${c.done ? "ticked without proof" : "not met"})`);
  }
  if (!parsed.criteria.length) out.push("No criteria.");
  out.push("", "### Pull requests and commits");
  if (!prs.length) out.push("None.");
  for (const x of prs) {
    const commits = (x.commits || []).map(c => `${c.oid} ${oneLine(c.headline, 120)}`);
    const more = (x.totalCommits || commits.length) - commits.length;
    out.push(`- ${x.url || "#" + x.number}: ${x.merged ? "merged" + (x.mergeCommit ? ", merge commit " + x.mergeCommit : "") : String(x.state || "").toLowerCase()}`);
    for (const c of commits) out.push(`  - ${c}`);
    if (more > 0) out.push(`  - and ${more} more`);
  }
  const shots = [];
  const add = t => { for (const u of imagesIn(t)) if (!shots.includes(u)) shots.push(u); };
  for (const id of Object.keys(p)) add(p[id].proof);
  for (const x of prs) add(x.body);
  for (const c of comments) if (trusted(c.association) && !isSummary(c)) add(c.body);
  out.push("", "### Screenshots");
  if (!shots.length) out.push("None.");
  for (const u of shots.slice(0, 40)) out.push(/^https?:\/\//.test(u) ? `- ![](${u})` : `- ${u}`);
  if (shots.length > 40) out.push(`- and ${shots.length - 40} more`);
  const why = (comments || []).filter(c => trusted(c.association) && /^Not planned:/.test(String(c.body || "").trim())).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt))).pop();
  const lines = [...notMet, ...(why ? [oneLine(splitLines(String(why.body).trim())[0], 1000)] : []), ...notDone.map(t => oneLine(t, 1000)).filter(Boolean).map(t => NOTE + t)];
  out.push("", "### Not done");
  out.push(...(lines.length ? lines.map(l => "- " + l) : ["Nothing."]));
  const text = out.join("\n");
  return cap(text, SUMMARY_MAX - 200).text + "\n\n" + SUMMARY_MARK + "\n" + CLAUDE_MARK;
}

// ---- the order ----
const ORDER_LINE = /^[ \t]*(?:[0-9]+[.)]|[-*])[ \t]+(\S+)/;
// The order issue's body → {lines, entries: [{ref, key, line}] (the first line of each story, top first), dups: [{ref,
// line}] (a story's later lines)}. `#n` is a story in the order's own repo. Any other line is kept and ignored.
export function parseOrder(body, orderRepo = "") {
  const lines = splitLines(body), entries = [], dups = [], seen = new Set();
  lines.forEach((line, i) => {
    const m = ORDER_LINE.exec(line);
    const ref = m ? parseRef(m[1].replace(/[,;:.]+$/, ""), orderRepo) : null;
    if (!ref) return;
    const key = refKey(ref);
    if (seen.has(key)) dups.push({ref: refText(ref), line: i}); else { seen.add(key); entries.push({ref: refText(ref), key, line: i}); }
  });
  return {lines, entries, dups};
}
export const orderRefs = (body, orderRepo = "") => parseOrder(body, orderRepo).entries.map(e => e.ref);

// The label after a story's reference on its order line: `1. owner/app#12 — waiting on: you (2 open)`. The parser reads
// only the reference, so the label is for the reader and a move of the line keeps it. A write replaces a label of this
// shape and leaves any other words after the reference alone.
const ORDER_LINE_FULL = /^([ \t]*(?:[0-9]+[.)]|[-*])[ \t]+)(\S+)(.*)$/;
const ORDER_LABEL_RX = /[ \t]+\u2014[ \t]+(?:waiting on: |Claude: working|blocked by ).*$/;
export const ORDER_LABEL_SEP = " \u2014 ";
// labelOf(refText) → text | "" (no label) | undefined (leave the line as it is). → the lines with each story's label.
export function labelOrderLines(lines, orderRepo, labelOf) {
  return lines.map(line => {
    const m = ORDER_LINE_FULL.exec(line);
    const ref = m ? parseRef(m[2].replace(/[,;:.]+$/, ""), orderRepo) : null;
    if (!ref) return line;
    const text = labelOf(refText(ref));
    if (text === undefined) return line;
    const rest = m[3].replace(ORDER_LABEL_RX, "");
    return m[1] + m[2] + rest + (text ? ORDER_LABEL_SEP + text : "");
  });
}

// One write of the order: a story's second line goes, the lines of `prune` (stories closed long ago) go, and then
// `move` puts one story where `place` says, or `remove` takes one out. Every other line stays as it was written.
//   place: {top: true} | {before: ref} | {after: ref} | {to: n} | {end: true}. `to` counts open ranked stories (isOpen
//   says which references are open; one it does not know counts as open), not lines.
// → {body, moved, removed: [refs], rank}
export function editOrder(body, orderRepo, {move = null, place = {end: true}, remove = null, prune = [], isOpen = () => true, labels = null} = {}) {
  const eol = eolOf(body), parsed = parseOrder(body, orderRepo);
  const key = r => refKey(typeof r === "string" ? (parseRef(r, orderRepo) || fail("not a story reference: " + r)) : r);
  const gone = new Set(prune.map(key)), removed = [];
  if (remove) gone.add(key(remove));
  const moving = move ? key(move) : "";
  if (moving) for (const k of ["before", "after"]) if (place[k] != null && key(place[k]) === moving) fail("a story cannot be ranked against itself");
  let kept = "";
  const drop = new Set(parsed.dups.map(d => d.line));
  for (const e of parsed.entries) {
    if (gone.has(e.key) && e.key !== moving) { drop.add(e.line); removed.push(e.ref); }
    else if (e.key === moving) { drop.add(e.line); kept = parsed.lines[e.line]; }
  }
  const lines = parsed.lines.filter((_, i) => !drop.has(i));
  const relabel = ls => labels ? labelOrderLines(ls, orderRepo, labels) : ls; // labels: ref text → label (labelOrderLines)
  if (!move) return {body: relabel(lines).join(eol), moved: false, removed, rank: 0};
  const now = parseOrder(lines.join("\n"), orderRepo).entries;
  const anchor = r => { const e = now.find(x => x.key === key(r)); if (!e) fail(`${typeof r === "string" ? r : refText(r)} is not in the order, so nothing can be ranked against it`); return e.line; };
  const open = now.filter(e => isOpen(e.ref));
  let at;
  if (place.top) at = now.length ? now[0].line : -1;
  else if (place.before != null) at = anchor(place.before);
  else if (place.after != null) at = anchor(place.after) + 1;
  else if (place.to != null) {
    const n = +place.to;
    if (!Number.isInteger(n) || n < 1) fail("a rank is a whole number, 1 or more");
    at = n <= open.length ? open[n - 1].line : -1;
  } else at = -1;
  if (at < 0) at = now.length ? now[now.length - 1].line + 1 : -2;
  const line = kept || "1. " + (typeof move === "string" ? refText(parseRef(move, orderRepo)) : refText(move));
  if (at === -2) { // an order with no story yet: after its text, with one empty line between
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    lines.push(...(lines.length ? [""] : []), line, "");
  } else {
    lines.splice(at, 0, line);
    if (at === lines.length - 1) lines.push("");
  }
  const out = relabel(lines).join(eol), after = parseOrder(out, orderRepo).entries.filter(e => isOpen(e.ref) || e.key === moving);
  return {body: out, moved: true, removed, rank: after.findIndex(e => e.key === moving) + 1};
}
export const newOrderBody = () => "The order stories are planned in, top first. One story per line; move a line to re-rank.\n";

// ---- the snapshot's caps (the poll's, section 8) ----
export function capStory(title, parsed) {
  let cut = false;
  const c = (text, max) => { const r = cap(text, max); cut = cut || r.cut; return r.text; };
  const out = {
    title: c(oneLine(title, 100000), CAPS.title), why: c(parsed.why, CAPS.why),
    criteria: parsed.criteria.slice(0, CAPS.criteria).map(x => ({id: x.id, text: c(x.text, CAPS.criterion), done: x.done, dropped: x.dropped})),
    notes: c(parsed.notes, CAPS.notes),
    other: parsed.other.slice(0, CAPS.other).map(o => ({heading: c(oneLine(o.heading), 200), text: c(o.text, CAPS.otherText)})),
    blockedBy: parsed.blockedBy.slice(0, CAPS.blockers), flags: parsed.flags, format: parsed.format,
  };
  if (parsed.criteria.length > CAPS.criteria || parsed.other.length > CAPS.other || parsed.blockedBy.length > CAPS.blockers) cut = true;
  return {...out, cut};
}
