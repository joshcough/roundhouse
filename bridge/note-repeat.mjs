// bridge/note-repeat.mjs — one note per finished worker (issue #484). The bridge sends its own "Finished: <label>." note for a
// clean report (bridge/reports.mjs reportNote); a coordinator note right after it about the same worker made two notes
// for one finish. The CLI (--say, --done, --agent-done) asks this before sending and prints a warning, never a refusal:
// the coordinator may still add the one line the bridge's note missed. Pure: the notes, agents and to-dos are passed in
// (GET /v1/inbox, /v1/agents, /v1/todos), so the bridge itself stays thin. A Finished note is on the Work tab only now
// (to-do #3267: `routine`), so the warning is left for a bridge whose setting still shows it in Chat.
//
// The second half (to-do #3267, the same reply came three times) is the bridge's own check on a note Claude sends:
// repeatOfNote, asked by POST /v1/inbox and /v1/terminal/done before a note is stored.
import {reportLabel} from "./reports.mjs";

export const REPEAT_WINDOW_MS = 2 * 60 * 1000;
const s = v => String(v == null ? "" : v);
const esc = t => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// The words a note names an agent's change by: its PR/MR URL, "PR #12", "pull/12", "repo#12", and its branch.
export function changeMarks(a) {
  const res = (a && a.result) || {}, out = [];
  const ch = s(res.change).trim();
  const num = (/(?:#|!|\/pull\/|\/merge_requests\/)(\d+)\b/.exec(ch) || [])[1];
  if (/^https?:\/\//i.test(ch)) out.push(new RegExp(esc(ch.replace(/[?#].*$/, "").replace(/\/+$/, "")), "i"));
  if (num) {
    const repo = (/([\w.-]+)(?:#|!)\d+\b/.exec(ch) || /[\w.-]+\/([\w.-]+)\/(?:-\/)?(?:pull|merge_requests)\//.exec(ch) || [])[1];
    out.push(new RegExp(`(?:\\bpull/|\\bmerge_requests/|\\bPR\\s*#?|\\bMR\\s*!?)${num}\\b`, "i"));
    if (repo) out.push(new RegExp(`\\b${esc(repo)}[#!]${num}\\b`, "i"));
  }
  const br = s(res.branch).trim().replace(/^[^:\s]*:/, "");
  if (br.length >= 3 && !/^(main|master|live)$/.test(br)) out.push(new RegExp(`(^|[^\\w/.-])${esc(br)}($|[^\\w/-])`));
  return out;
}

// The bridge's Finished note this note would repeat, or null. text: the note; agent: --agent-done's id; closes: --closes
// rows; notes: inbox notes; agents: agent rows; todos: to-do rows. Answers {note, agent} (agent: the row it names).
export function finishedRepeat({text = "", agent = "", closes = [], notes = [], agents = [], todos = [], now = Date.now()} = {}) {
  const recent = (notes || []).filter(n => n && n.from === "bridge" && !n.routine && /^Finished: /.test(s(n.text)) && now - (+n.t || 0) <= REPEAT_WINDOW_MS && +n.t <= now + 5000);
  if (!recent.length) return null;
  const rows = new Map((todos || []).filter(t => t && t.id != null).map(t => [+t.id, t]));
  const closed = (closes || []).map(Number).filter(n => n > 0);
  for (const n of recent.sort((x, y) => (+y.t || 0) - (+x.t || 0))) {
    for (const a of (agents || []).filter(x => x && x.id && s(n.text).startsWith(`Finished: ${reportLabel(x)}.`))) {
      const ids = [s(a.id), s(a.aka)].filter(Boolean);
      const byAgent = agent && ids.includes(s(agent).trim());
      const byRow = closed.some(id => {
        const t = rows.get(id);
        return (Array.isArray(a.todos) && a.todos.map(Number).includes(id)) || (t && ((t.work && ids.includes(s(t.work.agent))) || (t.from && ids.includes(s(t.from.agent)))));
      });
      const byChange = changeMarks(a).some(re => re.test(s(text)));
      if (byAgent || byRow || byChange) return {note: n, agent: a};
    }
  }
  return null;
}

export function finishedRepeatWarning(hit, now = Date.now()) {
  if (!hit) return "";
  const ago = Math.max(0, Math.round((now - (+hit.note.t || now)) / 1000));
  return `warning: the bridge already sent a Finished note for ${reportLabel(hit.agent)}; send only what it missed (note #${hit.note.id}, ${ago}s ago).`;
}

// ---- the same note twice (to-do #3267)
export const AGAIN_WINDOW_MS = 10 * 60 * 1000;
export const AGAIN_LONG_WORDS = 12; // from here little words may differ; under it only the very same words are a repeat
export const AGAIN_MIN_WORDS = 5;   // shorter ones ("Got it.", "On it now.") are never refused
export const AGAIN_SHARE = 0.9;     // and the two texts share at least this much of their words
// Words that join a sentence and state nothing: a repeat may differ in these only. Never one that changes a fact (not,
// being, was, now, off, still, will).
const LITTLE = new Set("a an and the so also just it its is that this these which to do of".split(" "));
// A note's words (markdown and punctuation gone, emoji kept: a tick is not a cross) and the #numbers it names.
export function noteWords(text) {
  const t = s(text).toLowerCase().replace(/[\u2019']/g, "");
  return {rows: new Set(t.match(/#\d+/g) || []), words: t.replace(/#\d+/g, " ").match(/[\p{L}\p{N}]+|\p{Extended_Pictographic}/gu) || []};
}
const within = (a, b) => [...a].every(x => b.has(x));
// True when b says what a said: the same words in the same order. In a long text the little words and a #number only one
// of them names do not count; two that name different rows are two notes.
export function sameNote(a, b) {
  const x = noteWords(a), y = noteWords(b), short = Math.min(x.words.length, y.words.length);
  if (short < AGAIN_MIN_WORDS) return false;
  const rowsAlike = within(x.rows, y.rows) && within(y.rows, x.rows);
  if (short < AGAIN_LONG_WORDS) return rowsAlike && x.words.join(" ") === y.words.join(" ");
  if (!within(x.rows, y.rows) && !within(y.rows, x.rows)) return false;
  const main = ws => ws.filter(w => !LITTLE.has(w)).join(" ");
  if (main(x.words) !== main(y.words)) return false;
  const left = new Map(); for (const w of x.words) left.set(w, (left.get(w) || 0) + 1);
  let both = 0; for (const w of y.words) if (left.get(w) > 0) { both++; left.set(w, left.get(w) - 1); }
  return both / (x.words.length + y.words.length - both) >= AGAIN_SHARE;
}
// When a note was last said: its own time, or when the bridge refused its repeat (`saidAt`).
export const saidAt = n => Math.max(+(n && n.t) || 0, +(n && n.saidAt) || 0);
const claudes = n => !!n && n.from === "terminal" && !n.auto; // a note Claude sent, not one the bridge wrote for it
// The earlier note this one repeats, newest first, or null. app: the note's app id; appOf: a row's; images: picture ids
// (one the earlier note has not got: never a repeat); replyTo: the message it answers (two short answers to two messages are two).
export function repeatOfNote({text = "", app = "", from = "terminal", images = [], replyTo = null} = {}, notes = [], {appOf = a => a, now = Date.now()} = {}) {
  if (s(from) !== "terminal") return null;
  const msg = r => r && r.kind === "msg" ? +r.id : 0, brief = noteWords(text).words.length < AGAIN_LONG_WORDS;
  for (const n of [...(notes || [])].reverse()) {
    if (!claudes(n) || appOf(n.app) !== app || now - (+n.t || 0) > AGAIN_WINDOW_MS) continue;
    if (images.some(id => !(n.images || []).some(im => im && im.id === id))) continue;
    if (brief && msg(replyTo) && msg(n.replyTo) && msg(replyTo) !== msg(n.replyTo)) continue;
    if (sameNote(n.text, text)) return n;
  }
  return null;
}
// What Claude sent since `since` (GET /v1/inbox?sent=<ms>, asked by the Stop hook's reply guard): {sent: to this app,
// elsewhere: to another}. A refused repeat counts: its words are in the chat.
export function sentSince(notes, since, app, appOf = a => a) {
  const rows = (notes || []).filter(n => claudes(n) && saidAt(n) >= since), sent = rows.filter(n => appOf(n.app) === app).length;
  return {sent, elsewhere: rows.length - sent};
}
// The CLI's words for a refused repeat. Exit 0: nothing went wrong and nothing is left to do.
export const againText = (id, row = 0) => `${row ? `#${row} done; ` : ""}not sent twice: note #${id} already says this. Nothing to retry. To send it anyway: --say or --done with --again.`;
