// bridge/watchers.mjs — Watchers, phase 1 (docs/plans/2026-12-15-watchers.md; to-do #480): the jobs that run on a schedule
// outside the bridge (the CI watcher, the to-do sources poll, the live merger, the nightly tests) report each pass here,
// so a watcher that fails or stops running shows on the board instead of looking like a quiet one. The bridge only
// stores and serves: it runs nothing yet (that is phase 3). This file is pure: its imports are node:fs and node:path only.
//   - written only from a process on this Mac: `--service-beat <id> --label "<words>" [--every <seconds>] [--error "<text>"]`
//     → POST /v1/watchers {id, label, everySec?, error?} (server.mjs localCallerError)
//   - read: GET /v1/watchers → {watchers: [{id, label, at, everySec, nextAt, state, error?}]}, newest beat first. The Mac's
//     board reads it (BOARD_MAC_ROUTES) for its Watchers line on the Work view.
// watchers-state.json: {watchers: {<id>: {label, at, everySec, error?, okAt?}}}. A beat replaces that watcher's entry
// (an error is kept only while the newest beat carries one); okAt is the last beat with no error.
// state, decided here and served (the board draws it): "error" when the newest beat carries one; "late" when no beat
// came for LATE_INTERVALS intervals (missed two runs); else "ok".
// Bounded: WATCHERS_MAX watchers (a new id past it drops the one heard from longest ago); id, label and error are capped;
// every is 10 s to 7 days (default 300 s). A bad field refuses the beat (400) and changes nothing.
import fs from "node:fs";
import path from "node:path";

export const WATCHERS_MAX = 20, WATCHER_LABEL_MAX = 60, WATCHER_ERROR_MAX = 200;
export const WATCHER_EVERY_MIN_S = 10, WATCHER_EVERY_MAX_S = 7 * 24 * 3600, WATCHER_EVERY_DEFAULT_S = 300;
export const LATE_INTERVALS = 2;
export const WATCHERS_BODY_MAX = 4096;
export const WATCHER_ID = /^[a-z0-9][a-z0-9._-]{0,39}$/;
export const WATCHER_STATES = ["ok", "late", "error"];

const fail = (code, message) => Object.assign(new Error(message), {code});
// One line, at most max characters (an ellipsis marks the cut).
function line(v, max) {
  const s = String(v == null ? "" : v).replace(/\s+/g, " ").trim(), chars = [...s];
  return chars.length > max ? chars.slice(0, max - 1).join("").trimEnd() + "…" : s;
}

// watchers-state.json → {watchers: {id: entry}}; no file or one that does not parse → none (the next beat rewrites it).
export function watchersLoad(file) {
  let j; try { j = JSON.parse(fs.readFileSync(file, "utf8")); } catch { return {watchers: {}}; }
  const out = {};
  const w = j && typeof j.watchers === "object" && !Array.isArray(j.watchers) ? j.watchers : {};
  for (const [id, e] of Object.entries(w)) {
    if (!WATCHER_ID.test(id) || !e || typeof e.label !== "string" || !Number.isFinite(+e.at)) continue;
    out[id] = {label: line(e.label, WATCHER_LABEL_MAX), at: +e.at, everySec: everyOf(e.everySec), ...(e.error ? {error: line(e.error, WATCHER_ERROR_MAX)} : {}), ...(Number.isFinite(+e.okAt) && e.okAt ? {okAt: +e.okAt} : {})};
  }
  return {watchers: out};
}

export function watchersSave(file, box) {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(box, null, 1), {mode: 0o600});
  fs.renameSync(tmp, file);
}

const everyOf = v => { const n = Math.floor(+v); return Number.isFinite(n) && n >= WATCHER_EVERY_MIN_S && n <= WATCHER_EVERY_MAX_S ? n : WATCHER_EVERY_DEFAULT_S; };

// POST /v1/watchers's body → the checked beat, or throws a 400.
export function watcherParse(b) {
  if (!b || typeof b !== "object" || Array.isArray(b)) throw fail(400, "a beat is {id, label, everySec?, error?}");
  const id = String(b.id == null ? "" : b.id);
  if (!WATCHER_ID.test(id)) throw fail(400, "id is lower case letters, digits, . _ or -, at most 40 (like ci-watch)");
  const label = line(b.label, WATCHER_LABEL_MAX);
  if (!label) throw fail(400, "a beat needs a label (the words the board shows)");
  let everySec = WATCHER_EVERY_DEFAULT_S;
  if (b.everySec != null) {
    const n = +b.everySec;
    if (!Number.isInteger(n) || n < WATCHER_EVERY_MIN_S || n > WATCHER_EVERY_MAX_S) throw fail(400, `every is whole seconds, ${WATCHER_EVERY_MIN_S} to ${WATCHER_EVERY_MAX_S}`);
    everySec = n;
  }
  const error = b.error == null ? "" : line(b.error, WATCHER_ERROR_MAX);
  return {id, label, everySec, ...(error ? {error} : {})};
}

// One beat into the box (at: the bridge's clock). Answers the stored entry.
export function watcherBeat(box, body, now) {
  const b = watcherParse(body);
  const old = box.watchers[b.id];
  const e = {label: b.label, at: now, everySec: b.everySec, ...(b.error ? {error: b.error} : {})};
  const okAt = b.error ? old && old.okAt : now;
  if (okAt) e.okAt = okAt;
  if (!old) { // a new watcher past the cap: drop the one heard from longest ago
    const ids = Object.keys(box.watchers);
    if (ids.length >= WATCHERS_MAX) {
      const oldest = ids.sort((x, y) => box.watchers[x].at - box.watchers[y].at).slice(0, ids.length - WATCHERS_MAX + 1);
      for (const x of oldest) delete box.watchers[x];
    }
  }
  box.watchers[b.id] = e;
  return {id: b.id, ...e};
}

// The served state of one entry at now.
export function watcherState(e, now) {
  if (e.error) return "error";
  return now - e.at > LATE_INTERVALS * e.everySec * 1000 ? "late" : "ok";
}

// GET /v1/watchers: every watcher with its served state, newest beat first.
export function watchersView(box, now) {
  const list = Object.entries((box && box.watchers) || {}).map(([id, e]) => ({id, label: e.label, at: e.at, everySec: e.everySec, nextAt: e.at + e.everySec * 1000, state: watcherState(e, now), ...(e.error ? {error: e.error} : {}), ...(e.okAt ? {okAt: e.okAt} : {})}));
  list.sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : 1));
  return {watchers: list};
}

// The CLI's one line for a beat's answer.
export const watcherBeatText = w => "watcher " + (w && w.id) + ": " + (w && w.error ? "error noted" : "ok") + (w && Number.isFinite(w.everySec) ? ", next due in " + Math.round(w.everySec / 60 * 10) / 10 + " min" : "");
