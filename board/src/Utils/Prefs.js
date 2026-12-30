// Where the board's preferences live (to-do #1273). Two kinds, by the rule "set once, works everywhere; only what
// depends on a bridge is the bridge's":
// - a bridge's own (BRIDGE_KEYS: its to-do list repo, plan repo, Jira list, the draft, the token, its open rows, folds and
//   hide rules, the last note seen): kept per bridge. On a page whose origin is its bridge's (a browser at the bridge's
//   address, the Mac app's page of its own bridge) under board.<key>, as always; on a page whose origin shows several
//   bridges (the app's bundled board, a browser's paired profile) under board.<key>@<that bridge> ("app:<profile id>",
//   "link:<profile id>").
// - everything else is the device's (text size, layout, dock, lanes, tabs, folds): one copy for every bridge. In the app
//   the app holds it (window.nrPrefs.device, BridgeChat BoardDevicePrefs) and every page it loads, at any origin, reads
//   that copy and sends each change back (messageHandlers.nrPrefs). In a browser it is board.<key> of the page's
//   origin, which every bridge shown there shares (Settings > Profiles pairs other bridges into the same page); bridges
//   opened at different addresses are different origins, which a browser keeps apart by design.
// The move, once (board.@moved marks it done): at the first load after the update, a bridge reached through a shared
// origin takes the values the shared keys held (the live one: it was showing them; later bridges start from nothing),
// and the app takes that first page's device values (`seed`).
// Every read and write is wrapped: a private window or blocked storage gives the defaults and the board still draws.

export const BRIDGE_KEYS = Object.freeze(["token", "draft", "chatFrom", "outbox", "capture", "cardTraces", "todoRepo", "planRepo", "jiraList", "openTodos", "seenNoteT", "workHidden", "workJobFolds", "workTicketFolds", "todoGroupFolds", "jiraShowDone", "jiraEpic"]);
export const DEVICE_KEYS = Object.freeze(["chat", "lanes", "dock", "dockAuto", "agentsTab", "todoTab", "todoFrom", "planReady", "blockedFolded",
  "changesShowEnded", "systemJobs", "watchersFolded", "watcherGroupFolds", "workKindsOff", "workFiltersOpen", "workExpanded", "workBgOpen", "todoFiltersOpen", "appBarHidden", "settingsTab", "textSize", "project", "richBox", "hfUsed"]);
export const PREFIX = "board.";
export const MOVED = "board.@moved";
const LINK_ACTIVE = "roundhouse.link.active"; // Bridge/Link.js ACTIVE
const isBridge = k => BRIDGE_KEYS.includes(k);

// The bridge the page shows when its origin is shared: "app:<id>", "link:<id>", or "" (the origin is the bridge).
export function scopeOf(win, storage) {
  try { const n = win && win.nrPrefs; if (n && typeof n.profile === "string" && n.profile) return n.profile; } catch (_) { /* none */ }
  try { const a = JSON.parse((storage && storage.getItem(LINK_ACTIVE)) || "null"); if (a && typeof a.id === "string" && a.id) return "link:" + a.id; } catch (_) { /* none */ }
  return "";
}

export function createPrefs({win = globalThis, storage = null} = {}) {
  const st = (() => { if (storage) return storage; try { return win.localStorage || null; } catch (_) { return null; } })();
  const sget = k => { try { return st ? st.getItem(k) : null; } catch (_) { return null; } };
  const sset = (k, v) => { try { if (st) st.setItem(k, v); } catch (_) { /* full or blocked */ } };
  const sdel = k => { try { if (st) st.removeItem(k); } catch (_) { /* blocked */ } };
  const scope = scopeOf(win, st);
  const bridgeKey = k => PREFIX + k + (scope ? "@" + scope : "");
  // the app's copy of the device's values (an object), or null (a browser: the origin's storage holds them)
  const native = (() => { try { return win.nrPrefs && typeof win.nrPrefs === "object" && "device" in win.nrPrefs ? win.nrPrefs : null; } catch (_) { return null; } })();
  const post = m => { try { const h = win.webkit && win.webkit.messageHandlers && win.webkit.messageHandlers.nrPrefs; if (h) h.postMessage(m); } catch (_) { /* no app */ } };
  if (native && (native.device === null || typeof native.device !== "object")) {
    // the app has no copy yet: this page's own values become it (once; the app keeps the first seed only)
    const seed = {};
    for (const k of DEVICE_KEYS) { const v = sget(PREFIX + k); if (v != null) seed[k] = v; }
    native.device = seed;
    post({seed});
  }
  if (sget(MOVED) == null) {
    // the first load after the update: a bridge seen through this shared origin keeps what the shared keys held (it was
    // showing them); one whose origin is its own already has them. Later bridges start from nothing.
    if (scope) for (const k of BRIDGE_KEYS) { const v = sget(PREFIX + k); if (v != null && k !== "token" && sget(bridgeKey(k)) == null) sset(bridgeKey(k), v); }
    sset(MOVED, scope || "this");
  }
  const dev = native ? native.device : null;
  return {
    scope,
    get(k) {
      if (isBridge(k)) return sget(bridgeKey(k));
      if (dev) return Object.prototype.hasOwnProperty.call(dev, k) && typeof dev[k] === "string" ? dev[k] : null;
      return sget(PREFIX + k);
    },
    set(k, v) {
      if (isBridge(k)) return sset(bridgeKey(k), v);
      if (dev) { if (dev[k] === v) return undefined; dev[k] = v; post({key: k, value: v}); }
      return sset(PREFIX + k, v);
    },
    remove(k) {
      if (isBridge(k)) return sdel(bridgeKey(k));
      if (dev) { if (!(k in dev)) return sdel(PREFIX + k); delete dev[k]; post({key: k, value: null}); }
      return sdel(PREFIX + k);
    },
  };
}

// ---- the board's one (PureScript: Utils.Prefs), made at its first use
let one = null;
const prefs = () => one || (one = createPrefs());
export const getImpl = just => nothing => k => () => { const v = prefs().get(k); return v == null ? nothing : just(v); };
export const setImpl = k => v => () => { prefs().set(k, v); };
export const removeImpl = k => () => { prefs().remove(k); };
