// bridge/todorefs.mjs — a note never names a to-do number that was not assigned (to-do #835, msg #946).
//
// The failure: a reply said "queued (#757)" before --todo-add had run, and the row came out as #753. Two guards:
//   1. --todo-add --reply <msg n> | --reply-app <app> --reply-text "Queued ({row})."  the add and the reply are one call:
//      the CLI sends the note only after the bridge answered with the row, with {row} filled in (rowText). No number
//      is ever typed by hand.
//   2. todoRefRefusal: POST /v1/inbox and /v1/terminal/done (--say, --done) refuse a text that names a to-do the
//      bridge never made. Nothing is sent and the answered row stays open; the CLI prints the message and exits 1.
//
// What counts as naming a to-do (each "#n" in the text is read once, by the word before it):
//   - "to-do #n", "todo #n", "to-dos #a, #b and #c", "that to-do (#n)", "row #n", "rows #a/#b": a to-do. Refused when
//     n is above the highest number ever assigned (box.next): a done, dismissed or deleted row still passes.
//     "terminal row #n", "message row #n", "chat row #n" are messages.
//   - "msg #n", "PR #n", "note #n", "issue #n", "step #n", "run #n" and the like (OTHER), "repo#n", "&#n;", a "#n"
//     in a URL: something else; never checked. A list after one ("PRs #4, #5 and #6") is the same thing.
//   - a bare "#n" ("queued (#840)", "it is #840, not #841"): it may be a message, so it is refused only when it looks
//     like a row not added yet: above the highest to-do number by at most TODO_REF_GUESS_BAND, and not the message
//     this note answers. A bare message or PR number outside that band passes.
export const TODO_REF_GUESS_BAND = 20;

const OTHER = /^(?:msgs?|messages?|prs?|pulls?|requests?|mrs?|notes?|issues?|bugs?|tickets?|changes?|commits?|steps?|items?|runs?|builds?|jobs?|agents?|questions?|versions?|releases?|v|line|lines|page|pages|part|parts|chapter|track|tracks|bar|bars|test|tests|case|cases|attempt|try|pass|round|week|day|rank|place|peer)$/i;
const TODO = /^(?:to-?dos?)$/i, ROW = /^rows?$/i;
const NOT_TODO_ROW = /^(?:terminal|message|messages|msg|chat)$/i; // "terminal row #12" is a message
const SEP = /^\s*(?:,|\/|&|\+|and|or|,\s*and|,\s*or)\s*$/i; // between two numbers of one list

// Every "#n" of a text with what it names: [{n, as: "todo"|"other"|"bare"}].
export function todoRefs(text) {
  const s = String(text || ""), out = [];
  let prev = null; // the "#n" before this one: {end, as}
  for (const m of s.matchAll(/#(\d{1,9})(?![\w])/g)) {
    const at = m.index, before = s.slice(0, at), n = +m[1];
    let as;
    if (prev && SEP.test(s.slice(prev.end, at))) as = prev.as; // "#4, #5 and #6": one list, one kind
    else if (/[\w/&#=.-]$/.test(before)) as = "other"; // repo#12, a URL's #12, &#12;
    else {
      const lead = before.replace(/[("'“‘\[\s]+$/, "").replace(/\b(?:number|no\.?|nr\.?)$/i, "").trimEnd(); // "that to-do (" → "that to-do"
      const [, w0 = "", w = ""] = /(?:([A-Za-z]+)\s+)?([A-Za-z][A-Za-z-]*)$/.exec(lead) || []; // the word right before it (none after a number or a full stop), and the one before that
      as = TODO.test(w) ? "todo" : ROW.test(w) ? (NOT_TODO_ROW.test(w0) ? "other" : "todo") : OTHER.test(w) ? "other" : "bare";
    }
    out.push({n, as});
    prev = {end: at + m[0].length, as};
  }
  return out;
}

// The refusal for a note's text, or "". todoNext: the highest to-do number ever assigned (the box's `next`);
// answers: message numbers a bare "#n" may be (the row --done answers, a --reply-to).
export function todoRefRefusal(text, {todoNext = 0, answers = []} = {}) {
  const top = Math.max(0, Math.floor(+todoNext) || 0), mine = new Set((answers || []).map(Number));
  const bad = [...new Set(todoRefs(text).filter(r => r.as === "todo" ? r.n < 1 || r.n > top : r.as === "bare" && r.n > top && r.n <= top + TODO_REF_GUESS_BAND && !mine.has(r.n)).map(r => r.n))];
  if (!bad.length) return "";
  const names = bad.map(n => "#" + n).join(", "), one = bad.length === 1;
  return "note refused: it names " + (one ? "to-do " : "to-dos ") + names + ", but no to-do has " + (one ? "that number" : "those numbers") + " (" + (top ? "the newest is #" + top : "there are none yet") + "); nothing was sent. " +
    "A row's number is known only after --todo-add: add the row and send this in one call, --todo-add \"<title>\" ... --reply <msg n> --reply-text \"... {row} ...\" (or --reply-app <app>), " +
    "or run --todo-add first and use the number it prints. If " + (one ? names + " is" : "they are") + " not to-do" + (one ? "" : "s") + ", say what: \"msg " + "#" + bad[0] + "\", \"PR #" + bad[0] + "\", \"note #" + bad[0] + "\".";
}

// --reply-text with the row filled in: "{row}" (or "#{row}") becomes "#<id>".
export const ROW_MARK = "{row}";
export const rowText = (text, id) => String(text || "").replace(/#?\{row\}/g, "#" + id);

// The reply of a --todo-add line, checked before anything is sent: {msg, text} or {app, text}, or null when the line
// has none. Throws (the CLI exits 2) on a half-given or unusable one.
export function todoReplyArg({reply, app, text}) {
  if (reply == null && app == null && text == null) return null;
  const eg = "--todo-add \"<title>\" ... --reply <msg n> --reply-text \"Queued ({row}).\" (or --reply-app <app> for a note that answers no message)";
  if (text == null) throw new Error("--todo-add: --reply / --reply-app needs --reply-text: " + eg + "; nothing was sent");
  if (reply == null && app == null) throw new Error("--todo-add: --reply-text needs where it goes: " + eg + "; nothing was sent");
  if (reply != null && app != null) throw new Error("--todo-add: give --reply <msg n> or --reply-app <app>, not both; nothing was sent");
  const t = String(text).trim();
  if (!t.includes(ROW_MARK)) throw new Error("--todo-add: --reply-text has no {row}: write the row's number as {row}, e.g. \"Queued ({row}).\" (the bridge fills it in once the row exists); nothing was sent");
  if (reply != null) {
    const n = String(reply).trim().replace(/^#/, "");
    if (!/^\d+$/.test(n) || !(+n > 0)) throw new Error("--todo-add: --reply takes the message number it answers (--reply 946); nothing was sent");
    return {msg: +n, text: t};
  }
  const a = String(app).trim();
  if (!a) throw new Error("--todo-add: --reply-app takes an app id (--reply-app chat); nothing was sent");
  return {app: a, text: t};
}
