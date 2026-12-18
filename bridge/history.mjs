// Story #213: older chat pages from the bridge's archive. The live files keep the last 200 messages (terminal.json)
// and the last 200 notes (inbox.json); terminalAdd and inboxAdd append the rows they trim to
// <state>/archive/terminal-YYYY-MM.jsonl and inbox-YYYY-MM.jsonl (archiveRows in server.mjs), in id order, never
// dropped. GET /v1/board/thread?before=<t> answers from the live rows first and, when they run out, reads the archive
// one month at a time, newest first, until the page is full or the archive ends. So a device that never saw a row (a
// new phone, a board in a new browser) can still page back to the first one. Reads only: nothing is written or marked.
import fs from "node:fs";
import path from "node:path";
import {boardThread} from "./board.mjs";

const FILE_RE = /^(terminal|inbox)-(\d{4}-\d{2})\.jsonl$/;
export const CACHE_FILES = 12; // the archive files held parsed in memory by default (a month is well under a few MB)
export const CACHE_ALL_FILES = 240; // story #326: search reads every month in order, so its reader holds them all (20 years of terminal + inbox; a past month never changes)

// One state dir's archive. months(): the months that have a file, newest first. rows(name, month): that file's rows,
// parsed once and read again only when the file changes (its size or mtime). A file that is missing or damaged reads
// as fewer rows, never an error; a damaged line is skipped.
export function createArchive(dir, fsm = fs, {cap = CACHE_FILES} = {}) {
  const cache = new Map();
  const months = () => {
    let names = []; try { names = fsm.readdirSync(dir); } catch { return []; }
    const out = new Set();
    for (const n of names) { const m = FILE_RE.exec(n); if (m) out.add(m[2]); }
    return [...out].sort().reverse();
  };
  const rows = (name, month) => {
    const file = path.join(dir, name + "-" + month + ".jsonl");
    let st; try { st = fsm.statSync(file); } catch { cache.delete(file); return []; }
    const sig = st.size + ":" + st.mtimeMs, hit = cache.get(file);
    if (hit && hit.sig === sig) { cache.delete(file); cache.set(file, hit); return hit.rows; }
    let raw = ""; try { raw = fsm.readFileSync(file, "utf8"); } catch { return []; }
    const out = [];
    for (const line of raw.split("\n")) {
      if (!line) continue;
      try { const r = JSON.parse(line); if (r && typeof r === "object" && Number.isFinite(+r.id)) out.push(r); } catch { /* a damaged line */ }
    }
    cache.set(file, {sig, rows: out});
    while (cache.size > cap) cache.delete(cache.keys().next().value);
    return out;
  };
  return {months, rows, has: () => months().length > 0};
}

// The page of the conversation older than opts.before (bridge/board.mjs boardThread's answer: {rev, rows, more}),
// from the live rows and then the archive. A row in both (never expected) is the live one. `more`: older rows may
// still be there (the page was cut at the limit); false only when the live rows and every archive month were read.
export function threadPage(archive, terminalBox, inboxBox, app, opts) {
  const liveMsgs = (terminalBox && Array.isArray(terminalBox.msgs) ? terminalBox.msgs : []).filter(Boolean);
  const liveNotes = (inboxBox && Array.isArray(inboxBox.notes) ? inboxBox.notes : []).filter(Boolean);
  let r = boardThread({msgs: liveMsgs}, {notes: liveNotes}, app, opts);
  if (r.more || !archive) return r;
  const before = +(opts && opts.before) || 0;
  const mIds = new Set(liveMsgs.map(m => m.id)), nIds = new Set(liveNotes.map(n => n.id));
  let oldMsgs = [], oldNotes = [];
  const older = (rows, ids) => {
    const out = [];
    for (const x of rows) if (!ids.has(x.id) && (!before || +x.t < before)) { ids.add(x.id); out.push(x); }
    return out;
  };
  for (const month of archive.months()) {
    const m = older(archive.rows("terminal", month), mIds), n = older(archive.rows("inbox", month), nIds);
    if (!m.length && !n.length) continue;
    oldMsgs = [...m, ...oldMsgs]; oldNotes = [...n, ...oldNotes];
    r = boardThread({msgs: [...oldMsgs, ...liveMsgs]}, {notes: [...oldNotes, ...liveNotes]}, app, opts);
    if (r.more) return r;
  }
  return r;
}
