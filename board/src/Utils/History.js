// Story #213: chat history kept on this device, past the bridge's last 200. Every row of the conversation the board is
// served (the newest window at each poll, and each older page) is written to this device's IndexedDB, one record per
// row, per bridge. The chat draws the newest of them before the bridge answers (and with no bridge at all), and "Show
// older" pages back through them when the bridge cannot be reached; when it can, the bridge's older pages (which read
// on into its archive: bridge/history.mjs) are written here too. A row comes back with its ticks, star or tapback
// changed: the newer copy replaces the old (one record per kind and id), so nothing is ever shown twice.
// Bounded for the whole device: at most ROWS_MAX rows and BYTES_MAX bytes of their text; past either, the oldest rows
// (by time) go first. Settings > General shows how much is kept (sizeLine).
// A bridge's key is its profile's (historyKeyOf): pairing again or a new address keeps the history; a profile deleted
// takes its rows with it (prune). Unlike Utils/Kept.js, a bridge that asks for a token again does not clear it.
// Storage that is missing, blocked or full is never an error: the chat then works as before.

export const ROWS_MAX = 20000, BYTES_MAX = 50 * 1024 * 1024;
export const PAGE = 200; // rows per "Show older" page from the device, and drawn from it at open

// Kept.js's bridge keys, less what changes on pairing again: "app:<id>|kind|url|paired" → "app:<id>".
export const historyKeyOf = k => typeof k === "string" && k ? k.split("|")[0] : null;
const rowKey = r => r.kind + ":" + r.id;
const okRow = r => r && typeof r === "object" && (r.kind === "msg" || r.kind === "note") && Number.isFinite(+r.id) && Number.isFinite(+r.t);

// ---- stores of records {id: bridge + "\n" + kind:id, bridge, t, n (the text's length), text (the row as JSON)}
// get(id), put(rec), del(id); page(bridge, before, n): the bridge's n newest with t < before, newest first;
// oldest(n): the device's n oldest; meta(): {count, bytes} of the device; forBridge(): every {id, bridge}.
export function memoryRows() {
  const m = new Map();
  const all = () => [...m.values()];
  return {
    get: async id => m.get(id), put: async r => { m.set(r.id, {...r}); }, del: async id => { m.delete(id); },
    page: async (bridge, before, n) => all().filter(r => r.bridge === bridge && r.t < before).sort((a, b) => b.t - a.t || (a.id < b.id ? 1 : -1)).slice(0, n),
    oldest: async n => all().sort((a, b) => a.t - b.t).slice(0, n),
    meta: async () => ({count: m.size, bytes: all().reduce((s, r) => s + r.n, 0)}),
    forBridge: async () => all().map(r => ({id: r.id, bridge: r.bridge})),
  };
}
export function idbRows(name = "roundhouse-board-history") {
  let dbp = null;
  const db = () => dbp || (dbp = new Promise((resolve, reject) => {
    const r = globalThis.indexedDB.open(name, 1);
    r.onupgradeneeded = () => {
      const st = r.result.createObjectStore("rows", {keyPath: "id"});
      st.createIndex("bt", ["bridge", "t"]); st.createIndex("t", "t"); st.createIndex("n", "n"); st.createIndex("bridge", "bridge");
    };
    r.onsuccess = () => { r.result.onversionchange = () => { r.result.close(); dbp = null; }; resolve(r.result); };
    r.onerror = () => { dbp = null; reject(r.error); };
  }));
  const run = (mode, f) => db().then(d => new Promise((resolve, reject) => {
    const tx = d.transaction("rows", mode), out = {v: undefined};
    f(tx.objectStore("rows"), out);
    tx.oncomplete = () => resolve(out.v);
    tx.onerror = tx.onabort = () => reject(tx.error);
  }));
  // walks a cursor, collecting each step's value with f until f says stop
  const walk = (req, f) => { req.onsuccess = () => { const c = req.result; if (c && f(c) !== false) c.continue(); }; };
  return {
    get: id => run("readonly", (st, o) => { const r = st.get(id); r.onsuccess = () => { o.v = r.result; }; }),
    put: rec => run("readwrite", st => { st.put(rec); }),
    del: id => run("readwrite", st => { st.delete(id); }),
    page: (bridge, before, n) => run("readonly", (st, o) => {
      o.v = [];
      const range = IDBKeyRange.bound([bridge, -Infinity], [bridge, before === Infinity ? Infinity : +before], false, true);
      walk(st.index("bt").openCursor(range, "prev"), c => { o.v.push(c.value); return o.v.length < n; });
    }),
    oldest: n => run("readonly", (st, o) => { o.v = []; walk(st.index("t").openCursor(), c => { o.v.push(c.value); return o.v.length < n; }); }),
    meta: () => run("readonly", (st, o) => { o.v = {count: 0, bytes: 0}; walk(st.index("n").openKeyCursor(), c => { o.v.count++; o.v.bytes += +c.key || 0; }); }),
    forBridge: () => run("readonly", (st, o) => { o.v = []; walk(st.index("bridge").openKeyCursor(), c => { o.v.push({id: c.primaryKey, bridge: c.key}); }); }),
  };
}

// ---- one bridge's history. bridge: its key (historyKeyOf), or null (nothing is kept).
export function createHistory({store, bridge, rowsMax = ROWS_MAX, bytesMax = BYTES_MAX} = {}) {
  const on = !!(store && bridge), written = new Map(); // kind:id → the text last written or read (a poll's same row is no write)
  let totals = null, chain = Promise.resolve();
  const idOf = key => bridge + "\n" + key;
  const queue = f => { const p = chain.then(f); chain = p.catch(() => {}); return p; };
  const counted = async () => { if (!totals) totals = await store.meta(); return totals; };
  async function trim() {
    const tt = await counted();
    while (tt.count > rowsMax || tt.bytes > bytesMax) {
      const old = await store.oldest(tt.count > rowsMax ? Math.min(500, tt.count - rowsMax) : 50);
      if (!old.length) { totals = null; return; }
      for (const r of old) {
        if (tt.count <= rowsMax && tt.bytes <= bytesMax) break;
        await store.del(r.id); tt.count--; tt.bytes -= r.n;
        if (r.bridge === bridge) written.delete(r.id.slice(bridge.length + 1));
      }
    }
  }
  const H = {
    bridge: on ? bridge : null,
    // rows: as the bridge serves them ({kind, id, t, ...}); anything else is skipped
    add(rows) {
      if (!on || !Array.isArray(rows)) return chain;
      return queue(async () => {
        try {
          const tt = await counted();
          for (const r of rows) {
            if (!okRow(r)) continue;
            const key = rowKey(r), text = JSON.stringify(r);
            if (written.get(key) === text) continue;
            const id = idOf(key), had = await store.get(id);
            written.set(key, text);
            if (had && had.text === text) continue;
            await store.put({id, bridge, t: +r.t, n: text.length, text});
            if (had) tt.bytes += text.length - (+had.n || 0); else { tt.count++; tt.bytes += text.length; }
          }
          await trim();
        } catch (_) { totals = null; /* storage refused: the chat works as before */ }
      });
    },
    // The n newest rows older than `before` (a time; Infinity: the newest), in time order, and whether more are kept.
    older(before, n = PAGE) {
      if (!on) return Promise.resolve({rows: [], more: false});
      return queue(async () => {
        try {
          const recs = await store.page(bridge, before, n + 1), rows = [];
          for (const rec of recs.slice(0, n).reverse()) { try { const r = JSON.parse(rec.text); if (okRow(r)) { rows.push(r); written.set(rowKey(r), rec.text); } } catch (_) { /* a damaged record */ } }
          return {rows, more: recs.length > n};
        } catch (_) { return {rows: [], more: false}; }
      });
    },
    // The device's whole history: {count, bytes}.
    stats() {
      if (!store) return Promise.resolve({count: 0, bytes: 0});
      return queue(async () => { try { totals = await store.meta(); return {...totals}; } catch (_) { return {count: 0, bytes: 0}; } });
    },
    // The rows of bridges under `prefix` whose key is not one of `keys` (Kept.js's keys) go: profiles that are gone.
    prune(prefix, keys) {
      if (!store) return chain;
      const ok = new Set((keys || []).map(historyKeyOf));
      return queue(async () => {
        try { for (const r of await store.forBridge()) if (typeof r.bridge === "string" && r.bridge.startsWith(prefix) && !ok.has(r.bridge)) await store.del(r.id); } catch (_) { /* storage refused */ }
        totals = null;
      });
    },
  };
  return H;
}

// The Settings line (story #213 AC4).
const LIMIT = "Keeps up to " + ROWS_MAX.toLocaleString("en-US") + " messages or " + Math.round(BYTES_MAX / 1024 / 1024) + " MB; after that the oldest are removed.";
export function sizeLine({count, bytes}) {
  if (!count) return "No messages kept yet. " + LIMIT;
  const size = bytes < 1024 * 1024 ? (bytes / 1024).toFixed(1) + " KB" : (bytes / 1024 / 1024).toFixed(1) + " MB";
  return count.toLocaleString("en-US") + (count === 1 ? " message" : " messages") + " kept (" + size + "). " + LIMIT;
}

// ---- the board's one (PureScript: Utils.History). Its bridge is Utils/Kept.js's, set once Kept knows the page's.
let one = createHistory({store: null, bridge: null});
const store = () => { try { return globalThis.indexedDB ? idbRows() : null; } catch (_) { return null; } };
export const useImpl = keptKey => () => { const b = historyKeyOf(keptKey); one = createHistory({store: b ? store() : null, bridge: b}); };
// {prefix, keys} (Kept.pruneKeys) or null
export const pruneImpl = k => () => { if (k && typeof k.prefix === "string" && Array.isArray(k.keys)) createHistory({store: store(), bridge: null}).prune(k.prefix, k.keys); };
const promise = p => (onError, onSuccess) => { p().then(onSuccess, () => onSuccess(null)); return (e, onCErr, onCOk) => { onCOk(); }; };
// an answer of GET /v1/board/thread (its rows), or nothing
export const addImpl = answer => () => { if (answer && typeof answer === "object" && !answer.unchanged && Array.isArray(answer.rows)) one.add(answer.rows); };
// {rows, more}: an answer decodeThread reads
export const olderImpl = before => n => promise(() => one.older(before, n));
export const lineImpl = promise(() => one.stats().then(sizeLine));
