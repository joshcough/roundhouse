// bridge/delta.mjs — "only what changed since you last looked" for the board's lists (to-do #766): GET /v1/todos,
// /v1/agents, /v1/board/thread and /v1/changes with ?cur=<cursor>. A board that kept its rows (in memory while open, in
// its browser's storage between opens) sends the cursor it was last given and is answered one of three ways:
//   {unchanged: true, cur}                                     nothing moved
//   {delta: true, from, cur, ...head, <list>: [rows], gone: [keys], order?: [keys]}
//                                                              the rows that are new or differ, the keys that left, and
//                                                              every key in order when the order cannot be told from those
//   {...the whole answer, cur, stale?: true}                   the whole list. stale: the cursor was not one this bridge
//                                                              can answer from (another bridge, a log that started over
//                                                              or was cut, a cursor newer than the log): drop what you kept
// How: one log per list (and per app, for the thread). Each time a list is asked for, its rows as served are hashed and
// compared with the log: a row whose hash moved, a new row and a row that left each take the next sequence number. A
// cursor is "<the log's id>-<a sequence number>", so a delta is the rows numbered after it. The view is hashed as served,
// so a field the bridge works out (what waits on what, a count, a time's words) is seen to move like any other.
// The numbers are clock times in ms (never going back), so a log read back from its file after a restart goes on where
// it stopped; a cursor numbered between the file's last number and the restart (handed out, then the bridge died before
// saving) is stale (`gaps`: the last few such spans; older than those, every cursor is stale).
// No route's old answer changes: without ?cur the routes answer as before (?since=).
import crypto from "node:crypto";

export const CUR_RE = /^([a-z0-9]{8})-([0-9]{1,15})$/;
const hashOf = v => crypto.createHash("sha1").update(JSON.stringify(v)).digest("base64url").slice(0, 12);
const newLog = () => ({epoch: crypto.randomBytes(8).toString("hex").replace(/[^a-z0-9]/g, "").slice(0, 8).padEnd(8, "0"), seq: 0, floor: 0, orderSeq: 0, gaps: [], head: "", keys: [], rows: new Map(), gone: new Map(), stamp: null, full: null, used: 0});

// What a list is: the answer's field that holds the rows, a row's key, and `place`: a field that is only the row's
// index in the list (a new row at the top would move it on every row: it is left out of the hash, and the board
// numbers the rows again after folding a delta in) (the board's twin, which folds an answer
// into what it kept: board/src/Utils/Kept.js LISTS and fold).
export const LISTS = {
  todos: {list: "todos", keyOf: r => String(r.id), place: "ord"}, // ord: the row's place in the list as served (0, 1, …)
  agents: {list: "agents", keyOf: r => String(r.id)},
  thread: {list: "rows", keyOf: r => r.kind + ":" + r.id},
  changes: {list: "changes", keyOf: r => String(r.id)},
};

// createDeltas({now, goneMax, logsMax, saved}) — saved: what dump() answered (a file read back), or null.
export function createDeltas({now = () => Date.now(), goneMax = 4000, logsMax = 24, saved = null} = {}) {
  const logs = new Map();
  let dirty = false;
  if (saved && typeof saved === "object" && saved.v === 1 && saved.logs && typeof saved.logs === "object") {
    for (const [id, s] of Object.entries(saved.logs).slice(0, logsMax)) {
      try {
        if (!/^[a-z0-9]{8}$/.test(s.epoch) || !Number.isSafeInteger(s.seq) || !Array.isArray(s.rows) || !Array.isArray(s.gone)) continue;
        const l = newLog();
        Object.assign(l, {epoch: s.epoch, seq: s.seq, floor: +s.floor || 0, orderSeq: +s.orderSeq || 0, head: String(s.head || ""), keys: s.rows.map(r => String(r[0])), used: +s.used || 0,
          gaps: [...(Array.isArray(s.gaps) ? s.gaps : []).filter(g => Array.isArray(g) && g.length === 2).map(g => [+g[0] || 0, +g[1] || 0]), [s.seq, Math.max(s.seq, now())]]});
        while (l.gaps.length > 8) l.floor = Math.max(l.floor, l.gaps.shift()[1] + 1);
        for (const [k, h, q] of s.rows) l.rows.set(String(k), [String(h), +q || 0]);
        for (const [k, q] of s.gone) l.gone.set(String(k), +q || 0);
        logs.set(id, l);
      } catch { /* a damaged entry: that list starts over (its cursors are stale) */ }
    }
  }
  const logFor = id => {
    let l = logs.get(id);
    if (!l) {
      if (logs.size >= logsMax) { const oldest = [...logs].sort((a, b) => a[1].used - b[1].used)[0]; logs.delete(oldest[0]); }
      l = newLog(); logs.set(id, l); dirty = true;
    }
    l.used = now();
    return l;
  };
  // Folds the list as served now into its log. false: the list cannot be keyed (two rows with one key).
  function sync(l, full, spec) {
    const rows = Array.isArray(full[spec.list]) ? full[spec.list] : [], keys = rows.map(spec.keyOf);
    if (new Set(keys).size !== keys.length || (spec.place && rows.some((r, i) => r[spec.place] !== i))) return false;
    const {[spec.list]: _rows, ...headObj} = full, head = hashOf(headObj);
    let seq = 0;
    const next = () => seq || (seq = Math.max(l.seq + 1, now(), ...l.gaps.map(g => g[1] + 1)));
    const fresh = new Map(), added = new Set();
    rows.forEach((r, i) => {
      const k = keys[i], h = hashOf(spec.place ? {...r, [spec.place]: 0} : r), old = l.rows.get(k);
      if (!old) { added.add(k); if (l.gone.has(k)) { l.gone.delete(k); l.orderSeq = next(); } } // back after it left: its old place means nothing
      fresh.set(k, !old || old[0] !== h ? [h, next()] : old);
    });
    for (const k of l.keys) if (!fresh.has(k)) l.gone.set(k, next());
    if (head !== l.head) { l.head = head; next(); }
    // the order a board gets by itself: the rows it has, in their old order, then the new ones as listed
    const told = [...l.keys.filter(k => fresh.has(k)), ...keys.filter(k => added.has(k))];
    if (told.some((k, i) => k !== keys[i])) l.orderSeq = next();
    l.rows = fresh; l.keys = keys; l.full = full;
    if (seq) { l.seq = seq; dirty = true; }
    if (l.gone.size > goneMax) { // the oldest leave: a cursor from before them can no longer be answered
      const byAge = [...l.gone].sort((a, b) => a[1] - b[1]), cut = byAge.slice(0, l.gone.size - goneMax);
      for (const [k, q] of cut) { l.gone.delete(k); l.floor = Math.max(l.floor, q); }
    }
    return true;
  }
  const D = {
    // answer(name, scope, cur, make, stamp): the answer for GET <list>?cur=<cur>. make(): the whole answer as the route
    // serves it. stamp: when given and the same as last time, the list is not made again (the last one is answered from).
    answer(name, scope, cur, make, stamp = null) {
      const spec = LISTS[name], l = logFor(name + "|" + scope);
      if (!(stamp != null && l.stamp === stamp && l.full)) {
        const full = make();
        if (!sync(l, full, spec)) { l.stamp = null; return full; } // no cursor: the board asks for the whole list each time
        l.stamp = stamp;
      }
      const c = CUR_RE.exec(String(cur == null ? "" : cur)), at = l.epoch + "-" + l.seq, s = c ? +c[2] : 0;
      const given = cur != null && cur !== "" && cur !== "0";
      if (!c || c[1] !== l.epoch || s > l.seq || s < l.floor || l.gaps.some(g => s > g[0] && s <= g[1])) return {...l.full, cur: at, ...(given ? {stale: true} : {})};
      if (s === l.seq) return {unchanged: true, cur: at};
      const {[spec.list]: rows, ...head} = l.full;
      return {delta: true, from: String(cur), cur: at, ...head, [spec.list]: rows.filter((r, i) => l.rows.get(l.keys[i])[1] > s),
        gone: [...l.gone].filter(([, q]) => q > s).map(([k]) => k), ...(l.orderSeq > s ? {order: l.keys} : {})};
    },
    dirty: () => dirty,
    // What a file keeps (no rows, only their keys, hashes and numbers).
    dump() {
      dirty = false;
      const out = {};
      for (const [id, l] of logs) out[id] = {epoch: l.epoch, seq: l.seq, floor: l.floor, orderSeq: l.orderSeq, gaps: l.gaps, head: l.head, used: l.used, rows: l.keys.map(k => [k, ...l.rows.get(k)]), gone: [...l.gone]};
      return {v: 1, logs: out};
    },
  };
  return D;
}
