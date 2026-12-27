// bridge/pictures.mjs: every picture of one conversation, for the board's Pictures view (story #592). GET
// /v1/board/pictures?before=<t>&limit=<n> answers the messages that carry pictures, newest first: the ones the user
// sent (a message's "(screenshot: <path>)" lines, POST /v1/shot) and the ones the AI sent (a note's `images`, POST
// /v1/images), from the live files and the whole archive (bridge/history.mjs), so a device that never loaded the old
// chat still finds them. Plain records: the days, the narrowing and the search are the board's. No path is served.
// Reads only; the bridge never deletes a stored picture itself, so one that is not there any more (`gone`) was removed by hand.
import {DEFAULT_APP, currentApp} from "../tools/apps.mjs";
import {shownText} from "./served.mjs";
import {plainWords} from "./stars.mjs";
import {withoutShotFrom} from "./shot-lines.mjs";
import {FILE_LINE_RE} from "./files.mjs";

export const PICTURES_PAGE = 60, PICTURES_PAGE_MAX = 200; // messages in one answer
export const PICTURES_TEXT_MAX = 100000; // and the words in it, so an answer always fits the relay
export const SHOT_NAME = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z(-[1-9]\d?)?\.(png|jpg)$/; // as POST /v1/shot names them (BOARD_ID_ROUTES)
const IMAGE_ID = /^img_[a-z0-9]{6,40}$/;
const SHOT_LINE = /(?:^|\n)\(screenshot: ([^)\n]*)\)/g;
const appOf = v => currentApp(String(v == null || v === "" ? DEFAULT_APP : v).replace(/[^\w.-]/g, "_").slice(0, 40) || DEFAULT_APP);
const base = p => String(p).slice(String(p).lastIndexOf("/") + 1);

// The names of the pictures a message of his carries, in order, each once.
export function shotNames(text, shot = null) {
  const out = [...String(text || "").matchAll(SHOT_LINE)].map(m => base(m[1]));
  if (shot) out.push(base(shot)); // an older app named it beside the words
  return [...new Set(out)].filter(n => SHOT_NAME.test(n));
}
// His words with the picture and file lines out: "" when he sent the picture alone.
export function shotWordsOf(text) {
  const t = withoutShotFrom(String(text || "")).replace(SHOT_LINE, "").replace(FILE_LINE_RE, "").trim();
  return /^\((screenshot|file) only\)$/.test(t) ? "" : plainWords(t);
}

// The messages with pictures of app `app`, newest first: [{kind: "msg"|"note", id, t, from, text, ids}].
export function pictureRows(archive, terminalBox, inboxBox, app) {
  const msgs = new Map(), notes = new Map();
  if (archive) for (const month of [...archive.months()].reverse()) {
    for (const m of archive.rows("terminal", month)) msgs.set(m.id, m);
    for (const n of archive.rows("inbox", month)) notes.set(n.id, n);
  }
  for (const m of (terminalBox && Array.isArray(terminalBox.msgs) ? terminalBox.msgs : [])) if (m) msgs.set(m.id, m); // a row in both is the live one
  for (const n of (inboxBox && Array.isArray(inboxBox.notes) ? inboxBox.notes : [])) if (n) notes.set(n.id, n);
  const rows = [];
  for (const m of msgs.values()) { // what the thread shows of his (bridge/board.mjs boardThread)
    if (!m.acked || m.fwd || m.kind === "reaction" || !Number.isFinite(+m.t) || appOf(m.app) !== app) continue;
    const text = shownText(m.text, m.device), ids = shotNames(text, m.shot);
    if (ids.length) rows.push({kind: "msg", id: +m.id, t: +m.t, from: "you", text: shotWordsOf(text), ids: ids.map(id => ({id}))});
  }
  for (const n of notes.values()) {
    if (n.routine || !Array.isArray(n.images) || !n.images.length || !Number.isFinite(+n.t) || appOf(n.app) !== app) continue; // a routine note has no bubble
    const ids = n.images.filter(im => im && IMAGE_ID.test(String(im.id || "")));
    if (ids.length) rows.push({kind: "note", id: +n.id, t: +n.t, from: String(n.from || "terminal"), text: plainWords(n.text == null ? "" : n.text), ids: ids.map(im => ({id: im.id, w: +im.w || 0, h: +im.h || 0}))});
  }
  return rows.sort((a, b) => b.t - a.t || (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : b.id - a.id));
}

// One page older than `before`: {messages: [{kind, id, t, from, text, pictures: [{id, w, h, gone?}]}], more, totals: {mine,
// theirs}} (how many pictures there are in all). `look`:
// id → {w, h} of a stored picture, or null when its file is gone. Rows of one ms are never split over two pages.
export function picturesPage(rows, {before = 0, limit = PICTURES_PAGE, look = () => ({w: 0, h: 0})} = {}) {
  const max = Math.max(1, Math.min(PICTURES_PAGE_MAX, Math.floor(+limit) || PICTURES_PAGE)), b = +before || 0;
  const left = b ? rows.filter(r => r.t < b) : rows;
  let n = 0, words = 0;
  while (n < left.length && ((n < max && words < PICTURES_TEXT_MAX) || left[n].t === left[n - 1].t)) words += left[n++].text.length;
  return {
    messages: left.slice(0, n).map(({ids, ...r}) => ({...r, pictures: ids.map(p => { const f = look(p.id); return f ? {id: p.id, w: p.w || f.w || 0, h: p.h || f.h || 0} : {id: p.id, w: p.w || 0, h: p.h || 0, gone: true}; })})),
    more: n < left.length, totals: rows.reduce((a, r) => { a[r.kind === "msg" ? "mine" : "theirs"] += r.ids.length; return a; }, {mine: 0, theirs: 0}),
  };
}
