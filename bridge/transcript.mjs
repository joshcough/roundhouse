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
import {threadOrder} from "../views/thread.mjs";
import {transcriptMarkdown} from "../views/transcript.mjs"; // only for an older board that asks for the Markdown (no ?rows=1)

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
// The board's order (views/thread.mjs threadOrder, as bridge/board.mjs boardThread serves it): time, then kind, then id.
export const rowOrder = threadOrder;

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

// The answer: {rows, count, last (the cursor to send next time; null when nothing is new), more, first, until}: the board makes
// the file (views/transcript.mjs). markdown: true answers the older shape, {markdown, ...} with no rows, for a board that asks for it.
export function transcriptPage(rows, after, {tz = 0, now = Date.now(), rowsMax = TRANSCRIPT_ROWS_MAX, bytesMax = TRANSCRIPT_BYTES_MAX, markdown = false} = {}) {
  const fresh = after ? rows.filter(r => rowOrder(r, after) > 0) : rows;
  const page = [];
  let bytes = 0;
  for (const r of fresh) {
    if (page.length >= rowsMax || (page.length && bytes + r.text.length > bytesMax)) break;
    page.push(r); bytes += r.text.length;
  }
  const last = page.length ? cursorOf(page[page.length - 1]) : null;
  const tail = {count: page.length, last, more: page.length < fresh.length, first: page.length ? page[0].t : null, until: page.length ? page[page.length - 1].t : null};
  return markdown ? {markdown: page.length ? transcriptMarkdown(page, {tz, now, continued: !!after}) : "", ...tail} : {rows: page, ...tail};
}
