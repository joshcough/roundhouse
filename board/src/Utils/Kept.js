// What the board keeps between opens (to-do #766): the last to-dos, Work rows, conversation and MRs it was served, each
// with the bridge's cursor (bridge/delta.mjs: GET ...?cur=<cursor> answers only what changed since), so a reopened board
// draws at once and then asks only for the changes. Also Jira, the watchers line and the to-do graph, as last served
// (drawn at once; asked for again as before).
// Kept in IndexedDB, one record per bridge and list: a bridge is the page's own ("this:<host>"), a browser's paired
// profile ("link:<id>") or the app's profile ("app:<id>|<kind>|<address>|<paired>"). Only answers the board already
// shows are kept: no key, no token. Limits: one list's text at most ENTRY_MAX, at most BRIDGES_MAX bridges (the ones
// used longest ago go). clear(): this bridge's records (the bridge wants a token again); prune(): the records of
// profiles that are gone (deleted or paired again).
// Storage that is missing, blocked or full is never an error: the board then loads everything, as before.

// ---- the lists (bridge/delta.mjs LISTS)
export const LISTS = {
  todos: {list: "todos", keyOf: r => String(r.id), place: "ord"},
  agents: {list: "agents", keyOf: r => String(r.id)},
  thread: {list: "rows", keyOf: r => r.kind + ":" + r.id},
  changes: {list: "changes", keyOf: r => String(r.id)},
};
export const ENTRY_MAX = 3 * 1024 * 1024, BRIDGES_MAX = 4;

// An answer folded into what was kept: {kind: "unchanged"}, {kind: "whole", full} (the whole answer the board now
// holds; stale: the bridge could not answer from the cursor and sent everything), or {kind: "broken"} (a delta from
// another cursor than the kept one's, or not an answer: ask again with no cursor).
export function fold(name, kept, answer) {
  const spec = LISTS[name];
  if (!answer || typeof answer !== "object" || Array.isArray(answer)) return {kind: "broken"};
  if (answer.unchanged === true) return {kind: "unchanged"};
  if (!spec || answer.delta !== true) { const {stale, ...full} = answer; return {kind: "whole", full, stale: stale === true}; }
  if (!kept || typeof kept.cur !== "string" || kept.cur !== answer.from || !Array.isArray(answer[spec.list])) return {kind: "broken"};
  const {delta, from, gone, order, [spec.list]: changed, ...head} = answer;
  const by = new Map(changed.map(r => [spec.keyOf(r), r])), out = new Set(Array.isArray(gone) ? gone : []), seen = new Set();
  let rows = [];
  for (const r of Array.isArray(kept[spec.list]) ? kept[spec.list] : []) { const k = spec.keyOf(r); seen.add(k); if (by.has(k)) rows.push(by.get(k)); else if (!out.has(k)) rows.push(r); }
  for (const [k, r] of by) if (!seen.has(k)) rows.push(r);
  if (Array.isArray(order)) { const at = new Map(rows.map(r => [spec.keyOf(r), r])); rows = order.filter(k => at.has(k)).map(k => at.get(k)); }
  if (spec.place) rows = rows.map((r, i) => r[spec.place] === i ? r : {...r, [spec.place]: i}); // the row's place: its index
  return {kind: "whole", full: {...head, [spec.list]: rows}, stale: false};
}

// ---- stores: records {id: bridge + "\n" + name, bridge, name, at, text}
export function memoryStore() {
  const m = new Map();
  return {all: async () => [...m.values()].map(r => ({...r})), put: async r => { m.set(r.id, {...r}); }, del: async id => { m.delete(id); }};
}
export function idbStore(name = "roundhouse-board-kept") {
  const db = () => new Promise((resolve, reject) => {
    const r = globalThis.indexedDB.open(name, 1);
    r.onupgradeneeded = () => r.result.createObjectStore("kept", {keyPath: "id"});
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  const run = (mode, f) => db().then(d => new Promise((resolve, reject) => {
    const tx = d.transaction("kept", mode), r = f(tx.objectStore("kept"));
    tx.oncomplete = () => { d.close(); resolve(r && r.result); };
    tx.onerror = tx.onabort = () => { d.close(); reject(tx.error); };
  }));
  return {all: () => run("readonly", st => st.getAll()).then(x => x || []), put: r => run("readwrite", st => st.put(r)), del: id => run("readwrite", st => st.delete(id))};
}

// ---- one bridge's kept answers. bridge: its key (above), or null (nothing is kept).
export function createKept({store, bridge, now = () => Date.now(), saveMs = 1500, entryMax = ENTRY_MAX, bridgesMax = BRIDGES_MAX, setTimer = (f, ms) => setTimeout(f, ms)} = {}) {
  const mem = new Map(), waiting = new Set();
  let timer = null, chain = Promise.resolve();
  const on = !!(store && bridge);
  const idOf = name => bridge + "\n" + name;
  const quiet = p => { chain = chain.then(() => p()).catch(() => {}); return chain; };
  async function save() {
    timer = null;
    const names = [...waiting]; waiting.clear();
    for (const name of names) {
      const v = mem.get(name);
      let text = null; try { text = v == null ? null : JSON.stringify(v); } catch (_) { text = null; }
      if (text == null || text.length > entryMax) await store.del(idOf(name)); // too long to keep: asked for whole at the next open
      else await store.put({id: idOf(name), bridge, name, at: now(), text});
    }
  }
  const K = {
    bridge: on ? bridge : null,
    // Reads this bridge's records ({name: answer}); the bridges past the limit go, the ones used longest ago first.
    async open() {
      if (!on) return {};
      try {
        const all = await store.all(), out = {}, last = new Map();
        for (const r of all) if (r && typeof r.bridge === "string") last.set(r.bridge, Math.max(last.get(r.bridge) || 0, +r.at || 0));
        last.set(bridge, Infinity);
        const keepB = new Set([...last].sort((a, b) => b[1] - a[1]).slice(0, bridgesMax).map(e => e[0]));
        for (const r of all) {
          if (!r || !keepB.has(r.bridge)) { if (r && r.id != null) await store.del(r.id).catch(() => {}); continue; }
          if (r.bridge !== bridge || typeof r.name !== "string" || typeof r.text !== "string") continue;
          try { const v = JSON.parse(r.text); if (v && typeof v === "object") { mem.set(r.name, v); out[r.name] = v; } } catch (_) { /* a damaged record: asked for whole */ }
        }
        return out;
      } catch (_) { return {}; }
    },
    get: name => mem.get(name) || null,
    cursor: name => { const v = mem.get(name); return v && typeof v.cur === "string" ? v.cur : ""; },
    fold: (name, answer) => fold(name, mem.get(name) || null, answer),
    // A list is kept only with its cursor (a bridge that gives none answers a part of the list to ?since=).
    keep(name, full) {
      if (LISTS[name] && !(full && typeof full.cur === "string")) return K.drop(name);
      mem.set(name, full);
      if (!on) return;
      waiting.add(name);
      if (timer == null) timer = setTimer(() => quiet(save), saveMs);
    },
    drop(name) { const had = mem.delete(name); if (on && had) { waiting.delete(name); quiet(() => store.del(idOf(name))); } },
    // What waits is written now (the page is going away).
    flush() { return on && waiting.size ? quiet(save) : chain; },
    // This bridge's records go (it wants a token again: nothing of it stays on this device).
    clear() {
      mem.clear(); waiting.clear();
      return on ? quiet(async () => { for (const r of await store.all()) if (r && r.bridge === bridge) await store.del(r.id); }) : chain;
    },
    // The records of bridges under `prefix` that are not in `bridges` go (a profile deleted or paired again).
    prune(prefix, bridges) {
      if (!store) return chain;
      const ok = new Set(bridges);
      return quiet(async () => { for (const r of await store.all()) if (r && typeof r.bridge === "string" && r.bridge.startsWith(prefix) && !ok.has(r.bridge)) await store.del(r.id); });
    },
  };
  return K;
}

// ---- which bridge this page shows
export const appKeyOf = p => "app:" + String(p.id) + "|" + String(p.kind || "") + "|" + String(p.url || "") + "|" + (p.paired ? "1" : "0");
export const linkKeyOf = id => "link:" + String(id);
// The keys of a `shell` event's profiles, and their prefix: {prefix, keys, active} (null: not a shell event).
export function shellKeys(detail, inApp) {
  if (!detail || typeof detail !== "object" || detail.kind !== "shell" || !Array.isArray(detail.profiles)) return null;
  const ps = detail.profiles.filter(p => p && typeof p.id === "string" && p.id !== "this");
  const keyOf = p => inApp ? appKeyOf(p) : linkKeyOf(p.id);
  const live = ps.find(p => p.id === detail.active);
  return {prefix: inApp ? "app:" : "link:", keys: ps.map(keyOf), active: live ? keyOf(live) : null};
}
const inAppPage = win => { try { return win.location.protocol === "nr-board:" && !!(win.webkit && win.webkit.messageHandlers && win.webkit.messageHandlers.nrBridge); } catch (_) { return false; } };
// The page's bridge key: the browser's live profile, the app's (asked of its shell; null when it does not say within
// waitMs), or the bridge that served the page.
export function bridgeKey(win = globalThis, waitMs = 1500) {
  try {
    if (win.nrLink && win.nrLink.bridge && win.nrLink.active) return Promise.resolve(linkKeyOf(win.nrLink.active.id));
    if (inAppPage(win)) {
      const h = win.webkit.messageHandlers.nrNative;
      if (!h) return Promise.resolve(null);
      return new Promise(resolve => {
        const done = v => { clearTimeout(t); win.removeEventListener("nr-native", on); resolve(v); };
        const on = e => { const k = shellKeys(e && e.detail, true); if (k) done(k.active); };
        const t = setTimeout(() => done(null), waitMs);
        win.addEventListener("nr-native", on);
        try { h.postMessage({v: 1, op: "shell", action: "hello"}); } catch (_) { done(null); }
      });
    }
    if (win.location && /^https?:$/.test(win.location.protocol)) return Promise.resolve("this:" + win.location.host);
  } catch (_) { /* no page */ }
  return Promise.resolve(null);
}

// ---- the board's one (PureScript: Utils.Kept)
let one = createKept({store: null, bridge: null});
const store = () => { try { return globalThis.indexedDB ? idbStore() : null; } catch (_) { return null; } };
export const openImpl = (onError, onSuccess) => {
  let alive = true;
  const done = v => { if (alive) { alive = false; onSuccess(v); } };
  const guard = setTimeout(() => done({}), 1500); // storage that does not answer: the board loads everything, as before
  bridgeKey().then(async bridge => {
    one = createKept({store: bridge ? store() : null, bridge});
    const out = await one.open();
    try {
      globalThis.addEventListener("pagehide", () => { one.flush(); });
      globalThis.document.addEventListener("visibilitychange", () => { if (globalThis.document.visibilityState === "hidden") one.flush(); });
    } catch (_) { /* no page */ }
    return out;
  }).then(out => { clearTimeout(guard); done(out); }, () => { clearTimeout(guard); done({}); });
  return (e, onCErr, onCOk) => { alive = false; clearTimeout(guard); onCOk(); };
};
export const cursorImpl = name => () => one.cursor(name);
export const foldImpl = name => answer => () => { const r = one.fold(name, answer); return {kind: r.kind, full: r.kind === "whole" ? r.full : null, stale: r.stale === true}; };
export const keptImpl = just => nothing => name => () => { const v = one.get(name); return v ? just(v) : nothing; };
export const keepImpl = name => full => () => { one.keep(name, full); };
export const dropImpl = name => () => { one.drop(name); };
export const clearImpl = () => { one.clear(); };
export const pruneImpl = detail => () => { const k = shellKeys(detail, inAppPage(globalThis)); if (k) createKept({store: store(), bridge: null}).prune(k.prefix, k.keys); };
// story #213 (Utils/History.js keeps the chat history per the same bridge): this page's bridge key ("" for none), and a
// `shell` event's {prefix, keys} (null: not one)
export const bridgeImpl = () => one.bridge || "";
export const pruneKeysImpl = detail => () => shellKeys(detail, inAppPage(globalThis)) || null;

// ---- to-do #2291: the chat's place, kept for the next open (the app reopened, a reload). Saved a moment after the log
// stops moving (a save at pagehide read a log the page was already taking down): scrolled back, the first note on
// screen and how far its top is under the log's top; at the end (the log's data-follow is "1"), nothing, so the next
// open is at the end. One small string in localStorage per bridge (the key `open` found); never an error.
const placeKey = b => "board.chatPlace@" + b;
// the first note on screen of this log, and how far its top is under the log's top
const placeIn = log => {
  const top = log.getBoundingClientRect().top;
  const n = [...log.querySelectorAll(".bubble[id]")].find(x => x.getBoundingClientRect().bottom > top + 1);
  return n ? JSON.stringify({id: n.id, off: Math.round(n.getBoundingClientRect().top - top)}) : "";
};
export const hereNow = () => { const log = globalThis.document.querySelector(".chatlog:not(.starred-log)"); return log ? placeIn(log) : ""; }; // to-do #4293
const savePlace = () => {
  try {
    const b = one.bridge; if (!b) return;
    const log = globalThis.document.querySelector(".chatlog:not(.starred-log)");
    if (!log || !log.offsetParent) return; // Chat not on screen: what was kept stays
    if (log.dataset.follow === "1") { globalThis.localStorage.removeItem(placeKey(b)); return; }
    const at = placeIn(log);
    if (at) globalThis.localStorage.setItem(placeKey(b), at);
  } catch (_) { /* blocked storage */ }
};
let placeHooked = false, placeTimer = null;
export const watchPlaceImpl = () => {
  if (placeHooked || !globalThis.document) return;
  placeHooked = true;
  globalThis.document.addEventListener("scroll", e => {
    const t = e.target;
    if (!t || !t.classList || !t.classList.contains("chatlog")) return;
    clearTimeout(placeTimer);
    placeTimer = setTimeout(() => { placeTimer = null; savePlace(); }, 300);
  }, {capture: true, passive: true});
  // leaving within that moment: the save that was waiting goes now
  globalThis.document.addEventListener("visibilitychange", () => { if (globalThis.document.visibilityState === "hidden" && placeTimer) { clearTimeout(placeTimer); placeTimer = null; savePlace(); } });
};
export const placeImpl = () => { try { return (one.bridge && globalThis.localStorage.getItem(placeKey(one.bridge))) || ""; } catch (_) { return ""; } };
// the kept place put back: the note's top that far under the log's top again (false: no such note on screen). For the
// first few seconds the page settles (the header's notice, the pictures' boxes, the first round's rows) and the place is
// held there, until his own finger, wheel or key moves the log.
let letGo = null;
export const releasePlace = () => { if (letGo) letGo(); };
export const restorePlaceImpl = raw => () => {
  try {
    const p = JSON.parse(raw), log = globalThis.document.querySelector(".chatlog:not(.starred-log)");
    const n = p && typeof p.id === "string" ? globalThis.document.getElementById(p.id) : null;
    if (!log || !n || !log.contains(n) || typeof p.off !== "number") return false;
    const put = () => {
      const el = globalThis.document.getElementById(p.id);
      if (!el || !log.isConnected) return;
      const by = el.getBoundingClientRect().top - log.getBoundingClientRect().top - p.off;
      if (Math.abs(by) >= 0.5) log.scrollTop += by;
    };
    if (letGo) letGo();
    put();
    const ro = new ResizeObserver(put), stops = ["pointerdown", "touchstart", "wheel", "keydown"];
    const stop = letGo = () => { if (letGo === stop) letGo = null; ro.disconnect(); for (const k of stops) globalThis.removeEventListener(k, stop, true); };
    ro.observe(log);
    if (log.firstElementChild) ro.observe(log.firstElementChild);
    for (const k of stops) globalThis.addEventListener(k, stop, {capture: true, passive: true});
    setTimeout(stop, 4000);
    return true;
  } catch (_) { return false; }
};
