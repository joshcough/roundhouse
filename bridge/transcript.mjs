// Story #152: Save transcript. GET /v1/board/transcript?after=<cursor>&tz=<minutes> answers the board's conversation as
// one Markdown file: his messages and the AI's notes, oldest first, from the archive (bridge/history.mjs) and the live
// files, and only the rows after `after` (the cursor of the last row the device saved, which the device keeps: the
// bridge remembers nothing). Left out (AC3): an app's <context> block on his message (shownText), and the bridge's own
// automatic notes (auto: canned acks and quick answers; routine: the routine status lines), and his ❓ on a Work row (the
// bridge's words, not his). Who may ask: actor rule "transcript" (his own tap: the keyed board or a paired app).
// A file holds at most TRANSCRIPT_ROWS_MAX rows and about TRANSCRIPT_BYTES_MAX of text; past that `more` is true and the
// next save goes on from `last`. Reads only.
import {DEFAULT_APP, currentApp} from "../tools/apps.mjs";
import {shownText} from "./served.mjs";

export const TRANSCRIPT_ROWS_MAX = 5000, TRANSCRIPT_BYTES_MAX = 1024 * 1024;
const CURSOR_RE = /^(\d{1,15}):(msg|note):(\d{1,12})$/;

// A row's cursor, and the one in a query ("" or missing: from the start). Anything else is a 400.
export const cursorOf = r => r.t + ":" + r.kind + ":" + r.id;
export function cursorParse(v) {
  if (v == null || v === "") return null;
  const m = CURSOR_RE.exec(String(v));
  if (!m) throw Object.assign(new Error("after must be a cursor this bridge gave (<time>:<msg|note>:<id>)"), {code: 400});
  return {t: +m[1], kind: m[2], id: +m[3]};
}
// The zone's offset in minutes east of UTC (the board's own: -Date#getTimezoneOffset()); missing: this Mac's.
export function tzParse(v, now = Date.now()) {
  if (v == null || v === "") return -new Date(now).getTimezoneOffset();
  const n = Number(v);
  if (!Number.isInteger(n) || n < -840 || n > 840) throw Object.assign(new Error("tz must be whole minutes, -840 to 840"), {code: 400});
  return n;
}
// The board's order (bridge/board.mjs boardThread): time, then kind, then id.
export const rowOrder = (a, b) => a.t - b.t || (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : a.id - b.id);

// The rows of app `app` a transcript holds, oldest first: the archive's months (archive: createArchive, or null) and the
// live rows; a row in both is the live one.
export function transcriptRows(archive, terminalBox, inboxBox, app) {
  const appOf = v => currentApp(String(v == null || v === "" ? DEFAULT_APP : v).replace(/[^\w.-]/g, "_").slice(0, 40) || DEFAULT_APP);
  const msgs = new Map(), notes = new Map();
  const months = archive ? [...archive.months()].reverse() : []; // oldest first, so a later copy replaces an earlier one
  for (const month of months) {
    for (const m of archive.rows("terminal", month)) msgs.set(m.id, m);
    for (const n of archive.rows("inbox", month)) notes.set(n.id, n);
  }
  for (const m of (terminalBox && Array.isArray(terminalBox.msgs) ? terminalBox.msgs : [])) if (m) msgs.set(m.id, m);
  for (const n of (inboxBox && Array.isArray(inboxBox.notes) ? inboxBox.notes : [])) if (n) notes.set(n.id, n);
  const rows = [];
  for (const m of msgs.values()) {
    if (!m || appOf(m.app) !== app || !m.acked || m.fwd || m.kind === "reaction" || !Number.isFinite(+m.t)) continue;
    const text = shownText(m.text, m.device);
    if (text) rows.push({kind: "msg", id: +m.id, t: +m.t, who: "You", text});
  }
  for (const n of notes.values()) {
    if (!n || appOf(n.app) !== app || n.auto || n.routine || !Number.isFinite(+n.t)) continue;
    const text = String(n.text == null ? "" : n.text).trim(), pics = Array.isArray(n.images) ? n.images.length : 0;
    if (text || pics) rows.push({kind: "note", id: +n.id, t: +n.t, who: noteWho(n.from), text, pics});
  }
  return rows.sort(rowOrder);
}
// Who wrote a note, as the board names it (board ChatHelpers: terminal, claude or nothing is Claude).
export const noteWho = from => { const f = String(from == null ? "" : from).trim(); return !f || f === "terminal" || f === "claude" ? "Claude" : f.slice(0, 60); };

const pad = n => String(n).padStart(2, "0");
const at = (t, tz) => { const d = new Date(t + tz * 60000); return {day: d.getUTCFullYear() + "-" + pad(d.getUTCMonth() + 1) + "-" + pad(d.getUTCDate()), time: pad(d.getUTCHours()) + ":" + pad(d.getUTCMinutes())}; };

// A message's single line breaks kept in a Markdown viewer (a line ending in two spaces), outside ``` fences and blank
// lines; a chat message is typed line by line, not as paragraphs.
export function hardBreaks(text) {
  const lines = String(text).split("\n");
  let fence = false;
  return lines.map((l, i) => {
    if (/^\s*(```|~~~)/.test(l)) { fence = !fence; return l; }
    const next = lines[i + 1];
    return fence || i === lines.length - 1 || !l.trim() || next == null || !next.trim() || /^\s*(```|~~~)/.test(next) || / {2}$/.test(l) ? l : l + "  ";
  }).join("\n");
}

// The file: a title, one line of what it holds, a heading for each day, and each message under its writer and time.
// rows: transcriptRows's, after the cursor and within the caps. → string
export function transcriptMarkdown(rows, {tz = 0, now = Date.now(), continued = false} = {}) {
  const saved = at(now, tz), n = rows.length;
  const zone = "UTC" + (tz < 0 ? "-" : "+") + pad(Math.floor(Math.abs(tz) / 60)) + ":" + pad(Math.abs(tz) % 60);
  const head = [continued ? "# Chat transcript (continued)" : "# Chat transcript", "", "Saved " + saved.day + " " + saved.time + " (times are " + zone + "). " + n + (n === 1 ? " message" : " messages") +
    (n ? ", " + at(rows[0].t, tz).day + " " + at(rows[0].t, tz).time + " to " + at(rows[n - 1].t, tz).day + " " + at(rows[n - 1].t, tz).time : "") +
    (continued ? ". Goes on from this device's last save." : "."), ""];
  const out = [head.join("\n")];
  let day = "";
  for (const r of rows) {
    const w = at(r.t, tz);
    if (w.day !== day) { day = w.day; out.push("## " + day + "\n"); }
    const pics = r.pics ? "\n\n_(" + r.pics + (r.pics === 1 ? " picture" : " pictures") + " not included)_" : "";
    out.push("**" + r.who + "** · " + w.time + "\n\n" + hardBreaks(r.text) + pics + "\n");
  }
  return out.join("\n");
}

// The answer: {markdown, count, last (the cursor to send next time; null when nothing is new), more, first, until}.
export function transcriptPage(rows, after, {tz = 0, now = Date.now(), rowsMax = TRANSCRIPT_ROWS_MAX, bytesMax = TRANSCRIPT_BYTES_MAX} = {}) {
  const fresh = after ? rows.filter(r => rowOrder(r, after) > 0) : rows;
  const page = [];
  let bytes = 0;
  for (const r of fresh) {
    if (page.length >= rowsMax || (page.length && bytes + r.text.length > bytesMax)) break;
    page.push(r); bytes += r.text.length;
  }
  const last = page.length ? cursorOf(page[page.length - 1]) : null;
  return {markdown: page.length ? transcriptMarkdown(page, {tz, now, continued: !!after}) : "", count: page.length, last, more: page.length < fresh.length, first: page.length ? page[0].t : null, until: page.length ? page[page.length - 1].t : null};
}
