// tests/board-prefs.test.mjs — to-do #1273: the board's preferences are set once and hold on every bridge; only a
// bridge's own (BRIDGE_KEYS: repos, Jira list, draft, token, ...) are kept per bridge. board/src/Utils/Prefs.js, with
// a fake page: its storage, the app's copy (window.nrPrefs) and the app's message handler. The app's side is BridgeChat
// BoardDevicePrefs (swift/Tests/BridgeChatTests/BoardDevicePrefsTests.swift).
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync, readdirSync, statSync} from "node:fs";
import path from "node:path";
import {createPrefs, BRIDGE_KEYS, DEVICE_KEYS, MOVED} from "../board/src/Utils/Prefs.js";

const memStorage = (init = {}) => {
  const m = new Map(Object.entries(init));
  return {getItem: k => m.has(k) ? m.get(k) : null, setItem: (k, v) => { m.set(k, String(v)); }, removeItem: k => { m.delete(k); }, map: m};
};
// One app holding the device's copy, as BoardDevicePrefs does, and the pages it loads (each with its own origin's storage).
const fakeApp = (copy = null) => {
  const app = {copy, sent: []};
  app.page = (storage, profile) => {
    const win = {nrPrefs: {device: app.copy === null ? null : {...app.copy}, ...(profile ? {profile} : {})},
      webkit: {messageHandlers: {nrPrefs: {postMessage: m => {
        app.sent.push(m);
        if (m.seed) { if (app.copy === null) app.copy = {...m.seed}; return; }
        app.copy = {...(app.copy || {})};
        if (m.value === null) delete app.copy[m.key]; else app.copy[m.key] = m.value;
      }}}}};
    return createPrefs({win, storage});
  };
  return app;
};

test("every preference the board uses is either a bridge's or the device's, never both", () => {
  const src = path.join(import.meta.dirname, "../board/src");
  const files = [];
  const walk = d => { for (const f of readdirSync(d)) { const p = path.join(d, f); if (statSync(p).isDirectory()) walk(p); else if (p.endsWith(".purs")) files.push(p); } };
  walk(src);
  const used = new Set();
  for (const f of files) for (const m of readFileSync(f, "utf8").matchAll(/Prefs\.(?:get|set|remove) "([A-Za-z]+)"/g)) used.add(m[1]);
  used.add("textSize"); used.add("settingsTab"); // TextSize.prefKey, SettingsTab.prefKey
  for (const k of used) assert.ok(BRIDGE_KEYS.includes(k) !== DEVICE_KEYS.includes(k), `${k}: one kind`);
  for (const k of ["todoRepo", "planRepo", "jiraList", "jiraShowDone", "todoGroupFolds", "token", "draft"]) assert.ok(BRIDGE_KEYS.includes(k), k);
  for (const k of ["textSize", "lanes", "dock", "dockAuto", "appBarHidden"]) assert.ok(DEVICE_KEYS.includes(k), k);
  // the app refuses the same bridge keys (BridgeChat BoardDevicePrefs.bridgeKeys)
  const swift = readFileSync(path.join(import.meta.dirname, "../swift/Sources/BridgeChat/BoardDevicePrefs.swift"), "utf8");
  const set = swift.match(/bridgeKeys: Set<String> = \[([^\]]*)\]/)[1].match(/"[^"]+"/g).map(s => JSON.parse(s));
  assert.deepEqual([...set].sort(), [...BRIDGE_KEYS].sort());
});

test("a browser: one origin, two paired bridges — the text size and layout are shared, the to-do repo and draft are each bridge's", () => {
  const storage = memStorage();
  const win = {};
  const thisMac = createPrefs({win, storage});
  thisMac.set("textSize", "huge"); thisMac.set("todoRepo", "home/app"); thisMac.set("draft", "hi home");
  storage.setItem("roundhouse.link.active", JSON.stringify({id: "p2", origin: "https://work.example"}));
  const work = createPrefs({win, storage});
  assert.equal(work.scope, "link:p2");
  assert.equal(work.get("textSize"), "huge", "set once, on every bridge");
  assert.equal(work.get("todoRepo"), null, "a bridge paired after the move starts from nothing");
  work.set("todoRepo", "work/api"); work.set("lanes", "L1"); work.set("draft", "hi work");
  storage.removeItem("roundhouse.link.active");
  const back = createPrefs({win, storage});
  assert.equal(back.get("todoRepo"), "home/app"); assert.equal(back.get("draft"), "hi home");
  assert.equal(back.get("lanes"), "L1", "the layout set on Work holds here");
  assert.equal(storage.getItem("board.todoRepo@link:p2"), "work/api");
});

test("the browser's move, once: the live paired bridge keeps what the shared keys held; the token never moves", () => {
  const storage = memStorage({"board.todoRepo": "work/api", "board.jiraList": "J1", "board.token": "secret", "board.textSize": "large",
    "roundhouse.link.active": JSON.stringify({id: "p2", origin: "https://work.example"})});
  const p = createPrefs({win: {}, storage});
  assert.equal(p.get("todoRepo"), "work/api"); assert.equal(p.get("jiraList"), "J1"); assert.equal(p.get("textSize"), "large");
  assert.equal(p.get("token"), null, "a paired bridge never takes the page's token");
  assert.equal(storage.getItem(MOVED), "link:p2");
  p.remove("todoRepo");
  assert.equal(createPrefs({win: {}, storage}).get("todoRepo"), null, "removed stays removed: the move does not run again");
  storage.setItem("roundhouse.link.active", JSON.stringify({id: "p3", origin: "https://other.example"}));
  assert.equal(createPrefs({win: {}, storage}).get("jiraList"), null, "a second bridge does not take them");
});

test("a page whose origin is its own bridge keeps the plain keys, so nothing moves there", () => {
  const storage = memStorage({"board.todoRepo": "home/app", "board.token": "t"});
  const p = createPrefs({win: {}, storage});
  assert.equal(p.scope, ""); assert.equal(p.get("todoRepo"), "home/app"); assert.equal(p.get("token"), "t");
  assert.equal(storage.getItem(MOVED), "this");
});

test("the app: pages at different origins share the device's copy; each profile keeps its own repos", () => {
  const app = fakeApp({});
  const bundled = memStorage(), mac8788 = memStorage();
  const home = app.page(bundled, "app:H");
  home.set("textSize", "huge"); home.set("todoRepo", "home/app"); home.set("dockAuto", "1");
  assert.deepEqual(app.sent.map(m => m.key), ["textSize", "dockAuto"], "only device keys go to the app");
  const work = app.page(bundled, "app:W");
  assert.equal(work.get("textSize"), "huge"); assert.equal(work.get("todoRepo"), null);
  work.set("todoRepo", "work/api");
  const own = app.page(mac8788);   // the Mac app's page of its own bridge: another origin
  assert.equal(own.get("textSize"), "huge", "the copy reaches another origin");
  own.remove("dockAuto");
  assert.equal(app.page(bundled, "app:H").get("dockAuto"), null, "a removal too");
  assert.equal(app.page(bundled, "app:H").get("todoRepo"), "home/app");
  assert.equal(app.page(bundled, "app:W").get("todoRepo"), "work/api");
});

test("the app's move, once: no copy yet, so the first page's own device values become it; a copy already there wins", () => {
  const app = fakeApp(null);
  const live = app.page(memStorage({"board.textSize": "large", "board.lanes": "L", "board.todoRepo": "r", "board.transcript:x": "{}"}), "app:H");
  assert.deepEqual(app.copy, {textSize: "large", lanes: "L"}, "device keys only");
  assert.equal(live.get("textSize"), "large");
  app.page(memStorage({"board.textSize": "small"}), "app:W");
  assert.deepEqual(app.copy, {textSize: "large", lanes: "L"}, "the second page's values do not replace it");
  assert.equal(app.sent.filter(m => m.seed).length, 1);
  assert.equal(live.get("todoRepo"), "r", "the live profile kept the shared repo (the move)");
});

test("blocked storage and no app: defaults, never a throw", () => {
  const bad = {getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); }, removeItem() { throw new Error("blocked"); }};
  const p = createPrefs({win: {}, storage: bad});
  assert.equal(p.get("textSize"), null); p.set("textSize", "huge"); p.remove("todoRepo");
});
