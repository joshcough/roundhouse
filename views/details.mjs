// views/details.mjs: what of a note or a to-do is proof (how the work was checked, commits, paths, which worker said it)
// and is drawn folded under a small "Details", closed. The board runs this by FFI on every note and row it draws, old
// ones too; the app's BridgeChat/DetailsFold.swift is the same rule. tests/fixtures/parity/details-fold.json holds both
// to one set of answers. Nothing is lost: shown and details together are the whole text. The bridge stores the text as it
// came and still refuses a finished claim with no proof (bridge/proof-note.mjs).
//
//   foldNote(text)  a chat note: its "Proved by: ..." and "Not proved: ..." parts, wherever they stand
//   foldTodo(text)  a to-do's detail: the same, and whole lines of proof, commits, paths and "(from worker ...)"
// Both answer {shown, details}; details is "" when there is nothing to fold.
//
// A "Not proved" that changes what the reader should expect (it is not on their device yet, it still fails) stays in
// sight as "Not checked yet: ...". What follows the proof in the same paragraph stays too, unless it is more proof.

const LABEL = /(^|\s)(?:[-*•]\s+)?(\(?)(?:\*\*|__)?(Proved by|Not proved|Proof|For you|Left|Not done|Next|Summary)(?:\*\*|__)?:(?:\*\*|__)?\s*/; // a capital: "is proved by:" in a sentence is no label
const PROOF_LABEL = /^(?:Proved by|Proof|Not proved)$/;
const EVIDENCE = /\b(?:tests?|pass(?:ed|es|ing)?|suite|PRs?|commits?|screenshots?|reviewer|merged|checked|verified|ran|builds?|built|green|logs?|CI)\b|\d+\s*(?:\/|of)\s*\d+|\b(?=[0-9a-f]*\d)[0-9a-f]{7,40}\b|(?:^|\s)~?\/\S+\//i;
const FOR_READER = /\b(?:you|your|yours|next|tell me|I will|I'll)\b|\?/i;
const MATTERS = /\b(?:you|your|yours|iPad|iPhone|phone|device|until|install(?:ed)?|live|released?|deployed|restart(?:ed)?|will not|won't|does not|doesn't|cannot|can't|might|still|only|missing|fail(?:s|ed)?|broken|not (?:done|fixed|finished|working))\b/i;
const BULLET = /^\s*(?:[-*•]|\d+[.)])\s|^\s{2,}\S/;
const FENCE = /^\s*```/;
const TODO_LINE = /^\s*(?:[-*•]\s+)?(?:\*\*)?(?:Commits?|Paths?|Files?|Worktree|Branch|Change|Logs?|Sha)(?:\*\*)?:(?:\*\*)?\s*\S/i;
const TODO_BARE = /^\s*(?:\(from worker .*\)|no draft|~?\/[\w.@+-]+(?:\/[\w.@+-]*)+|(?=[0-9a-f]*\d)[0-9a-f]{7,40})\s*$/i;
const TODO_NAMED = /^\s*(?:[-*•]\s+)?(?:\*\*)?[A-Z][\w' -]{0,24}:/;
const DATA = /^\s*[[{]/; // a JSON dump is folded as data (Utils.DataFold), never cut in the middle

// "One. Two? Three" as ["One. ", "Two? ", "Three"].
const sentences = s => s.match(/[\s\S]*?[.!?]+\)?(?=\s|$)\s*|[\s\S]+$/g) || [];
const words = s => s.replace(/[*_\s]+$/, "").trim();

// One line's parts: what stays, what folds, and whether its proof goes on in the list under it ("Proved by:" alone).
function cutLine(line) {
  const m = LABEL.exec(line);
  if (!m) return {shown: line, details: [], open: false, cut: false};
  const before = line.slice(0, m.index) + (PROOF_LABEL.test(m[3]) ? "" : m[0]);
  const rest = line.slice(m.index + m[0].length);
  if (!PROOF_LABEL.test(m[3])) { const r = cutLine(rest); return {...r, shown: before + r.shown}; }
  const n = LABEL.exec(rest), body = n ? rest.slice(0, n.index) : rest;
  const after = n ? cutLine(rest.slice(n.index).trimStart()) : {shown: "", details: [], open: false};
  const ss = sentences(body), first = words(ss[0] || "");
  let k = 1; while (k < ss.length && EVIDENCE.test(ss[k]) && !FOR_READER.test(ss[k])) k++;
  const shows = m[3] === "Not proved" && MATTERS.test(first);
  const folded = words(ss.slice(shows ? 1 : 0, k).join("")), open = !words(body) && !n;
  const close = s => m[2] ? s.replace(/\)(?=[.!?]*$)/, "") : s; // "(Proved by: x)": its bracket went with the label
  const said = shows ? "Not checked yet: " + close(first) : "";
  const details = folded || open ? [(m[3] + ": " + close(folded)).trim()] : [];
  const lead = before.trimEnd(), dot = m[2] && lead && !/[.!?:;,]$/.test(lead) ? "." : ""; // the bracket stood before the sentence's full stop
  const shown = [lead + dot, said, words(ss.slice(k).join("")), after.shown].filter(x => x.trim()).join(" ");
  return {shown: before.trim() ? shown : shown.trimStart(), details: [...details, ...after.details], open: open || after.open, cut: true};
}

function fold(text, todo) {
  const t = String(text == null ? "" : text), whole = {shown: t, details: ""};
  if (DATA.test(t)) return whole;
  const shown = [], details = [];
  let fenced = false, open = false, more = false, cut = false; // open: the proof's list goes on under its label; more: a to-do's proof over several lines
  for (const line of t.split("\n")) {
    if (FENCE.test(line)) { fenced = !fenced; open = more = false; shown.push(line); continue; }
    if (fenced) { shown.push(line); continue; }
    if (open && BULLET.test(line) || more && line.trim() && !TODO_NAMED.test(line) && !TODO_BARE.test(line)) { details.push(line); continue; }
    open = more = false;
    if (todo && (TODO_LINE.test(line) || TODO_BARE.test(line))) { if (!/^\s*no draft\s*$/i.test(line)) details.push(line.trim()); else details.push("No message to pass on"); continue; }
    const c = cutLine(line);
    details.push(...c.details); open = c.open; cut = cut || c.cut;
    more = todo && c.details.length > 0 && !c.shown.trim();
    if (c.shown.trim() || !c.details.length) shown.push(c.shown);
  }
  if (!details.length && !cut) return whole;
  const kept = shown.join("\n").replace(/\n{3,}/g, "\n\n").replace(/^\n+|\s+$/g, "");
  return kept || todo ? {shown: kept, details: details.join("\n")} : whole; // a note that is all proof is shown as it came
}
export const foldNote = text => fold(text, false);
export const foldTodo = text => fold(text, true);
