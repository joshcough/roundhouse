// bridge/addons.mjs: add-ons (docs/add-ons.md). An add-on is an optional bridge feature in its own folder: addon.json
// (the manifest: id, name, the route prefixes it answers, its settings, its installer) and addon.mjs (the code, loaded
// into the bridge's process). The bridge finds them at start, checks each manifest, loads the code, mounts its routes
// and lists them all at GET /v1/addons; the board shows that list at Settings > Add-ons.
//
// Rules this file keeps:
// - A bad add-on never stops the bridge: a manifest that fails the check, an import that throws, a create() that
//   throws are each state "error" with the message, and its routes answer 503.
// - An add-on's routes are whole first segments under /v1/ that no core route and no other add-on owns.
// - An add-on that is off or failed to load answers 503 {error: {message}, install: true} on its routes: the answer
//   the apps already show for "not installed on the Mac".
// - Which add-ons are on, and their settings: <state>/addons.json (0600). A setting whose env var is set is locked:
//   the env var wins, as a command-line flag does for the bridge's own settings.
// - Code is read once, at start. On / off and settings are live (the add-on reads ctx.settings() when it needs one).
import fs from "node:fs";
import path from "node:path";
import {pathToFileURL} from "node:url";

export const ADDON_API = 1;
export const ADDONS_FILE = "addons.json";
export const ADDONS_BODY_MAX = 4096;
export const ADDON_ID_RE = /^[a-z][a-z0-9-]{1,30}$/;
export const ADDON_ROUTE_RE = /^\/v1\/[a-z][a-z0-9-]{1,30}$/;
export const ADDON_SECONDS_MAX = 86400;
// A verdict word an add-on adds to the read-only helper's (routeVerdict): capitals, and never one of the helper's own.
export const ROUTE_HEAD_RE = /^[A-Z][A-Z_]{1,20}$/;
export const ROUTE_HEADS_CORE = ["ANSWER", "NEEDS_AI"];
// Add-ons that live on this Mac only, outside the checkout: <state>/local-addons/<id>/ (docs/add-ons.md "Where things live").
export const LOCAL_ADDONS_DIR = "local-addons";
// The first path segments under /v1/ the bridge itself answers: an add-on may not take one (tests/addons.test.mjs
// reads server.mjs and fails when a core route is missing here).
// States: ready · not-installed · installing · update · off · error (bridge/addon-jobs.mjs adds the middle two).
export const CORE_ROUTES = ["addons", "agents", "ai-session", "apns", "app-key", "app-state", "asks", "asks-gone", "backup", "backups", "board", "bridge", "changes", "chat", "code-host",
  "deploy", "desk", "diff", "doctor", "file", "grants", "handback-check", "images", "inbox", "installs", "jira", "jobs", "merge-queue", "models", "pacing", "peer", "phone", "processes", "questions", "queue-ready", "session", "sessions", "shot", "status", "stems", "stories", "takes",
  "terminal", "terminal-prefs", "todos", "tokens", "usage", "watchers"];
export const ADDON_HOSTS = ["github", "gitlab"]; // bridge/codehost.mjs CODE_HOSTS (tests/code-host.test.mjs holds them equal)
const ACTIONS = ["install", "update", "uninstall", "check"];
const SETTING_TYPES = ["bool", "seconds", "choice"];
const isObj = v => !!v && typeof v === "object" && !Array.isArray(v);
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const text = (v, max) => typeof v === "string" && v.trim() !== "" && v.length <= max;
const fail = (code, message) => Object.assign(new Error(message), {code});

// One manifest, checked. → {manifest} (only the known fields, with defaults filled in) or {error: one sentence}.
// taken: route → the id of the add-on that already owns it.
export function addonManifestCheck(m, {taken = {}, core = CORE_ROUTES} = {}) {
  if (!isObj(m)) return {error: "addon.json is not a JSON object"};
  if (typeof m.id !== "string" || !ADDON_ID_RE.test(m.id)) return {error: "id must be lower-case letters, digits and dashes (2 to 31 characters, a letter first)"};
  if (!text(m.name, 60)) return {error: "name is missing (up to 60 characters)"};
  if (m.about != null && (typeof m.about !== "string" || m.about.length > 300)) return {error: "about is up to 300 characters"};
  if (!text(m.version, 40)) return {error: "version is missing"};
  if (!Number.isInteger(m.api) || m.api < 1) return {error: "api must be a whole number (this bridge's add-on API is " + ADDON_API + ")"};
  if (m.api > ADDON_API) return {error: `needs a newer Roundhouse (it was written for add-on API ${m.api}; this bridge has ${ADDON_API})`};
  const routes = m.routes == null ? [] : m.routes;
  if (!Array.isArray(routes) || routes.length > 8) return {error: "routes is a list of up to 8 path prefixes"};
  for (const r of routes) {
    if (typeof r !== "string" || !ADDON_ROUTE_RE.test(r)) return {error: "a route is /v1/<name> (lower-case letters, digits and dashes): " + JSON.stringify(String(r).slice(0, 60))};
    if (core.includes(r.slice(4))) return {error: `${r} is one of the bridge's own routes`};
    if (taken[r] && taken[r] !== m.id) return {error: `${r} already belongs to the add-on ${taken[r]}`};
  }
  if (new Set(routes).size !== routes.length) return {error: "a route is listed twice"};
  const dataDir = m.dataDir == null ? "addons/" + m.id : m.dataDir;
  if (typeof dataDir !== "string" || !/^[a-z0-9][a-z0-9._-]{0,40}(\/[a-z0-9][a-z0-9._-]{0,40})?$/.test(dataDir) || dataDir.includes("..")) return {error: "dataDir is a folder name under the bridge's state folder"};
  if (m.dataDirEnv != null && !/^BRIDGE_[A-Z0-9_]{1,40}$/.test(String(m.dataDirEnv))) return {error: "dataDirEnv names a BRIDGE_* variable"};
  const out = {id: m.id, name: m.name.trim(), about: (m.about || "").trim(), version: m.version.trim(), api: m.api, routes: [...routes], dataDir, ...(m.dataDirEnv ? {dataDirEnv: m.dataDirEnv} : {})};
  // hosts (story #175): the code hosts it works with ("github", "gitlab"); none named: every host. On a bridge whose
  // code host is not listed it is not offered (GET /v1/addons leaves it out) and its routes answer 503.
  if (m.hosts != null) {
    if (!Array.isArray(m.hosts) || !m.hosts.length || m.hosts.some(h => !ADDON_HOSTS.includes(h)) || new Set(m.hosts).size !== m.hosts.length) return {error: "hosts is a list of code hosts: " + ADDON_HOSTS.join(", ")};
    out.hosts = [...m.hosts];
  }
  if (m.download != null) {
    if (!isObj(m.download) || !Number.isFinite(m.download.bytes) || m.download.bytes < 0 || !text(m.download.words, 120)) return {error: "download is {bytes, words}"};
    out.download = {bytes: Math.round(m.download.bytes), words: m.download.words.trim()};
  }
  if (m.installVersion != null) { if (!text(m.installVersion, 40)) return {error: "installVersion is a short text"}; out.installVersion = m.installVersion.trim(); }
  for (const a of ACTIONS) {
    if (m[a] == null) continue;
    const bad = scriptError(m[a]);
    if (bad) return {error: `${a}: ${bad}`};
    out[a] = [...m[a]];
  }
  const settings = m.settings == null ? [] : m.settings;
  if (!Array.isArray(settings) || settings.length > 20) return {error: "settings is a list of up to 20"};
  out.settings = [];
  for (const s of settings) {
    const bad = settingDefError(s);
    if (bad) return {error: "settings: " + bad};
    if (out.settings.some(x => x.key === s.key)) return {error: "settings: " + s.key + " is listed twice"};
    out.settings.push({key: s.key, label: s.label.trim(), help: (s.help || "").trim(), type: s.type, ...(s.choices ? {choices: [...s.choices]} : {}), default: has(s, "default") ? s.default : s.type === "bool" ? false : s.type === "seconds" ? 0 : s.choices[0], ...(s.env ? {env: s.env} : {})});
  }
  return {manifest: out};
}
// A script the bridge may run: a plain file name in the add-on's own folder, then flags. Never a path, never a shell string.
function scriptError(v) {
  if (!Array.isArray(v) || !v.length || v.length > 12 || v.some(x => typeof x !== "string" || !x || x.length > 80)) return "a list: the script's file name, then its flags";
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,60}$/.test(v[0]) || v[0].includes("..")) return "the script is a file in the add-on's own folder (a plain name, no path)";
  return "";
}
function settingDefError(s) {
  if (!isObj(s) || typeof s.key !== "string" || !/^[a-z][A-Za-z0-9]{0,30}$/.test(s.key) || s.key === "on") return "a setting needs a key (a letter first, then letters and digits; not \"on\")";
  if (!text(s.label, 100)) return s.key + " needs a label";
  if (s.help != null && (typeof s.help !== "string" || s.help.length > 300)) return s.key + ": help is up to 300 characters";
  if (!SETTING_TYPES.includes(s.type)) return s.key + ": type is one of " + SETTING_TYPES.join(", ");
  if (s.type === "choice" && (!Array.isArray(s.choices) || !s.choices.length)) return s.key + ": a choice needs its choices";
  if (s.choices != null && (!Array.isArray(s.choices) || s.choices.length > 12 || s.choices.some(c => !(Number.isFinite(c) || text(c, 40))))) return s.key + ": choices are up to 12 numbers or short texts";
  if (s.env != null && !/^BRIDGE_[A-Z0-9_]{1,40}$/.test(String(s.env))) return s.key + ": env names a BRIDGE_* variable";
  if (has(s, "default") && valueError(s, s.default)) return s.key + ": the default is " + valueError(s, s.default);
  return "";
}
function valueError(d, v) {
  if (d.type === "bool") return typeof v === "boolean" ? "" : "not true or false";
  if (d.type === "seconds") return Number.isInteger(v) && v >= 0 && v <= ADDON_SECONDS_MAX ? "" : `not a whole number of seconds from 0 to ${ADDON_SECONDS_MAX}`;
  return d.choices.includes(v) ? "" : "not one of " + d.choices.join(", ");
}
// A setting's value from its env var (text): the type's reading, or undefined when the variable says nothing usable.
function envValue(d, raw) {
  const t = String(raw == null ? "" : raw).trim();
  if (!t) return undefined;
  if (d.type === "bool") return ["1", "on", "true", "yes"].includes(t.toLowerCase());
  if (/^\d+$/.test(t)) return Number(t); // seconds, or a choice among numbers (any whole number: the launch agent's value stands)
  return d.type === "choice" && d.choices.includes(t) ? t : undefined;
}

// A folder the bridge may load code from: absolute, a real folder, owned by the bridge's user, not writable by others.
export function addonPathError(dir, uid = process.getuid ? process.getuid() : null) {
  if (typeof dir !== "string" || !path.isAbsolute(dir)) return "the folder must be an absolute path";
  let st; try { st = fs.lstatSync(dir); } catch { return "no such folder"; }
  if (!st.isDirectory()) return "not a folder (a link is not followed)";
  if (uid != null && st.uid !== uid) return "the folder belongs to another user";
  if (st.mode & 0o022) return "the folder is writable by other users";
  return "";
}

// <state>/addons.json: {addons: {<id>: {on, settings: {}}}}. Missing or unreadable: nothing set (every add-on on, defaults).
export function addonsConfigLoad(stateDir) {
  let j; try { j = JSON.parse(fs.readFileSync(path.join(stateDir, ADDONS_FILE), "utf8")); } catch { return {addons: {}}; }
  const out = {addons: {}};
  if (!isObj(j) || !isObj(j.addons)) return out;
  for (const [id, e] of Object.entries(j.addons)) {
    if (!ADDON_ID_RE.test(id) || !isObj(e)) continue;
    out.addons[id] = {...(typeof e.on === "boolean" ? {on: e.on} : {}), settings: isObj(e.settings) ? {...e.settings} : {}};
  }
  return out;
}
export function addonsConfigSave(stateDir, cfg) {
  fs.mkdirSync(stateDir, {recursive: true});
  const f = path.join(stateDir, ADDONS_FILE), tmp = f + "." + process.pid + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 1) + "\n", {mode: 0o600});
  fs.renameSync(tmp, f);
}
// One change from the Mac's board or a local program: {on?, <setting>: value | null} (null: back to the default).
// → the new config; throws {code, message}.
export function addonsConfigPatch(stateDir, manifest, body, env = process.env) {
  if (!isObj(body) || !Object.keys(body).length) throw fail(400, "a change is {on?, <setting>: value}");
  const cfg = addonsConfigLoad(stateDir), e = cfg.addons[manifest.id] || (cfg.addons[manifest.id] = {settings: {}});
  for (const [k, v] of Object.entries(body)) {
    if (k === "on") { if (typeof v !== "boolean") throw fail(400, "on is true or false"); e.on = v; continue; }
    const d = manifest.settings.find(s => s.key === k);
    if (!d) throw fail(400, `${manifest.name} has no setting ${JSON.stringify(k.slice(0, 40))}`);
    if (d.env && envValue(d, env[d.env]) !== undefined) throw fail(409, `${d.label} is set by ${d.env} in the bridge's launch agent; change it there`);
    if (v === null) { delete e.settings[k]; continue; }
    const bad = valueError(d, v);
    if (bad) throw fail(400, `${d.label}: ${bad}`);
    e.settings[k] = v;
  }
  addonsConfigSave(stateDir, cfg);
  return cfg;
}
// Every setting of one add-on: {key: {value, locked}}. The env var first, then the file, then the default.
export function addonSettings(manifest, entry, env = process.env) {
  const out = {};
  for (const d of manifest.settings) {
    const fromEnv = d.env ? envValue(d, env[d.env]) : undefined;
    const saved = entry && entry.settings && has(entry.settings, d.key) && !valueError(d, entry.settings[d.key]) ? entry.settings[d.key] : undefined;
    out[d.key] = fromEnv !== undefined ? {value: fromEnv, locked: true} : {value: saved !== undefined ? saved : d.default, locked: false};
  }
  return out;
}

// The answer on an add-on's route while it is off or not loaded: what the apps already show for "not on the Mac".
export const notLoaded = name => ({error: {message: `${name} is not loaded on the Mac (Settings > Add-ons)`}, install: true});

// One slot for heavy work on the Mac, shared by every add-on (ctx.heavy): busy() → the label of what runs, or null;
// claim(label) → release(), or null when something else holds it.
export function heavySlot() {
  let held = null;
  return {busy: () => held, claim(label) { if (held) return null; const mine = held = String(label || "a heavy job"); let done = false; return () => { if (!done && held === mine) held = null; done = true; }; }};
}

// The add-ons of one bridge. dirs: [{dir, source: "builtin" | "path"}], each a folder of add-on folders; a later one
// with the id of an earlier one replaces it. base: what every add-on's ctx carries besides its own id, folders and
// settings ({json, claude, agentEvent, sysOf(id)}). load() is async (the code is imported); everything else is sync.
// host(): the bridge's code host now (bridge/codehost.mjs); an add-on whose manifest names other hosts is left out.
export function createAddons({dirs = [], stateDir, base = {}, env = process.env, log = () => {}, importer = f => import(pathToFileURL(f).href), host = () => null}) {
  const entries = new Map(); // id → {id, manifest, dir, source, dataDir, inst, error}
  const heavy = base.heavy || heavySlot();
  const cfgEntry = id => addonsConfigLoad(stateDir).addons[id];
  const fits = e => { const h = host(); return !h || !e || !Array.isArray(e.manifest.hosts) || e.manifest.hosts.includes(h); };
  const isOn = id => { const e = cfgEntry(id); return (!e || e.on !== false) && fits(entries.get(id)); };
  const settingsOf = e => Object.fromEntries(Object.entries(addonSettings(e.manifest, cfgEntry(e.id), env)).map(([k, v]) => [k, v.value]));

  async function load() {
    const found = [];
    for (const {dir, source} of dirs) {
      let names; try { names = fs.readdirSync(dir).sort(); } catch { continue; }
      for (const n of names) {
        const d = path.join(dir, n);
        if (!fs.existsSync(path.join(d, "addon.json"))) continue;
        found.push({dir: d, source, folder: n});
      }
    }
    // read and check each manifest; a later folder with the same id replaces the earlier one
    const byId = new Map();
    for (const f of found) {
      let m = null, error = source(f) && addonPathError(f.dir);
      if (!error) { try { m = JSON.parse(fs.readFileSync(path.join(f.dir, "addon.json"), "utf8")); } catch (err) { error = "addon.json does not parse: " + err.message; } }
      const id = m && typeof m.id === "string" && ADDON_ID_RE.test(m.id) ? m.id : null;
      if (!id) { if (ADDON_ID_RE.test(f.folder) && !byId.has(f.folder)) byId.set(f.folder, {...f, id: f.folder, raw: null, error: error || "addon.json has no usable id"}); else log(`add-ons: ${f.dir} skipped: ${error || "addon.json has no usable id"}`); continue; }
      byId.set(id, {...f, id, raw: m, error});
    }
    const taken = {};
    for (const f of byId.values()) {
      const e = {id: f.id, dir: f.dir, source: f.source, manifest: {id: f.id, name: f.id, about: "", version: "", api: ADDON_API, routes: [], dataDir: "addons/" + f.id, settings: []}, dataDir: path.join(stateDir, "addons", f.id), inst: null, error: f.error || null};
      entries.set(f.id, e);
      if (e.error) { log(`add-ons: ${f.id}: ${e.error}`); continue; }
      const c = addonManifestCheck(f.raw, {taken});
      if (c.error) { e.error = c.error; if (isObj(f.raw) && text(f.raw.name, 60)) e.manifest.name = f.raw.name.trim(); log(`add-ons: ${f.id}: ${c.error}`); continue; }
      e.manifest = c.manifest;
      for (const r of c.manifest.routes) taken[r] = f.id;
      e.dataDir = (c.manifest.dataDirEnv && String(env[c.manifest.dataDirEnv] || "").trim()) || path.join(stateDir, c.manifest.dataDir);
      try {
        const mod = await importer(path.join(f.dir, "addon.mjs"));
        if (typeof mod.default !== "function") throw new Error("addon.mjs has no default export create(ctx)");
        const inst = mod.default({...base, api: ADDON_API, id: e.id, dir: e.dir, dataDir: e.dataDir, settings: () => settingsOf(e), log: t => log(`${e.id}: ${t}`), heavy, sys: typeof base.sysOf === "function" ? base.sysOf(e.id) : undefined});
        if (!inst || typeof inst.handle !== "function" || typeof inst.status !== "function") throw new Error("create(ctx) must return {handle, status}");
        e.inst = inst;
      } catch (err) { e.error = "did not load: " + (err && err.message || err); log(`add-ons: ${f.id}: ${e.error}`); }
    }
    return list();
  }
  const source = f => f.source !== "builtin"; // a built-in's folder is the bridge's own checkout: no ownership check

  const list = () => [...entries.values()];
  const get = id => entries.get(id) || null;
  function statusOf(e) {
    if (!e || !e.inst) return {installed: false, assets: []};
    try { const s = e.inst.status() || {}; return {installed: !!s.installed, assets: Array.isArray(s.assets) ? s.assets : [], ...(isObj(s.extra) ? {extra: s.extra} : {})}; }
    catch (err) { return {installed: false, assets: [], error: "status: " + err.message}; }
  }
  // extra(e, status) → fields another module (the install jobs) adds to an add-on's state and view
  let extraOf = () => ({});
  function stateOf(e, st = statusOf(e)) {
    if (e.error) return "error";
    if (!isOn(e.id)) return "off";
    const x = extraOf(e, st);
    if (x.state) return x.state;
    return st.installed ? "ready" : "not-installed";
  }
  // installed and on: what GET /v1/jobs' old booleans say
  const installed = id => { const e = get(id); return !!e && !e.error && isOn(id) && statusOf(e).installed; };
  const extra = id => { const e = get(id); return e ? statusOf(e).extra || null : null; };
  const states = () => Object.fromEntries(list().filter(fits).map(e => [e.id, stateOf(e)]));

  function freeBytes() { try { const s = fs.statfsSync(stateDir); return Number(s.bavail) * Number(s.bsize); } catch { return null; } }
  // The list as the boards show it. editable: the Mac's own board or a program on the Mac (every action). local: it may
  // see folders. install: a caller that may only start an install (a device that carries the bridge's token).
  function view({editable = false, local = false, install = false} = {}) {
    const free = freeBytes();
    return {editable, addons: list().filter(fits).map(e => {
      const st = statusOf(e), m = e.manifest, x = extraOf(e, st), vals = addonSettings(m, cfgEntry(e.id), env);
      return {id: e.id, name: m.name, about: m.about, version: m.version, source: e.source, state: stateOf(e, st), on: isOn(e.id), loaded: !!e.inst, routes: m.routes,
        ...(m.download ? {download: m.download} : {}),
        assets: st.assets.map(a => ({id: String(a.id), label: String(a.label || a.id), present: !!a.present, bytes: (x.assetBytes && x.assetBytes[a.id]) || 0, ...(a.linked ? {linked: true} : {})})),
        bytes: x.bytes || 0, ...(free == null ? {} : {freeBytes: free}), ...(x.job ? {job: x.job} : {}), ...(x.last ? {last: x.last} : {}),
        settings: m.settings.map(d => ({key: d.key, label: d.label, help: d.help, type: d.type, ...(d.choices ? {choices: d.choices} : {}), value: vals[d.key].value, locked: vals[d.key].locked})),
        actions: e.error ? [] : (x.actions || []).filter(a => editable || (install && a === "install")), error: e.error || st.error || null, ...(local ? {dir: e.dir, dataDir: e.dataDir} : {})};
    })};
  }

  function patch(id, body) {
    const e = get(id);
    if (!e || !fits(e)) throw fail(404, "no add-on " + JSON.stringify(String(id).slice(0, 40)) + (e ? " for this bridge's code host" : ""));
    addonsConfigPatch(stateDir, e.manifest, body, env);
    if (body.on === false && e.inst && typeof e.inst.stop === "function") { try { e.inst.stop("turned off"); } catch (err) { log(`${e.id}: stop: ${err.message}`); } }
    return e;
  }

  const owner = pathname => list().find(e => e.manifest.routes.some(r => pathname === r || pathname.startsWith(r + "/"))) || null;
  // true when an add-on answered. extra: {json, waitMax, ...} from the server, passed on to the add-on's handle.
  async function handle(req, res, url, extra) {
    const e = owner(url.pathname);
    if (!e) return false;
    if (!e.inst || !isOn(e.id)) { req.resume(); extra.json(res, 503, notLoaded(e.manifest.name)); return true; }
    try { if (await e.inst.handle(req, res, url, extra)) return true; }
    catch (err) {
      log(`${e.id}: ${err && err.stack || err}`);
      if (!res.headersSent) extra.json(res, 500, {error: {message: `${e.manifest.name}: ${err && err.message || err}`}}); else try { res.end(); } catch { /* gone */ }
      return true;
    }
    extra.json(res, 404, {error: {message: "not found"}});
    return true;
  }
  // ---- what a loaded add-on may say about chats (docs/add-ons.md "Chats"): both optional, both asked only of an add-on
  // that is loaded and on, and a throw is one log line, never the chat's failure.
  const live = fn => list().filter(e => e.inst && !e.error && typeof e.inst[fn] === "function" && isOn(e.id));
  // How the chat with this key runs: null (as every chat), or {lean: true, sys?} from the first add-on that claims it.
  function chatKind(key) {
    for (const e of live("chatKind")) {
      try { const k = e.inst.chatKind(String(key || "")); if (isObj(k) && k.lean === true) return {lean: true, ...(text(k.sys, 20000) ? {sys: k.sys} : {})}; }
      catch (err) { log(`${e.id}: chatKind: ${err.message}`); }
    }
    return null;
  }
  // The extra verdicts the read-only helper may give on one terminal row: [{id, head, sys, run(row) → the watcher's line or null}].
  function routeVerdicts(row) {
    const out = [];
    for (const e of live("routeVerdict")) {
      try {
        const v = e.inst.routeVerdict(row);
        if (!isObj(v) || typeof v.head !== "string" || !ROUTE_HEAD_RE.test(v.head) || ROUTE_HEADS_CORE.includes(v.head) || !text(v.sys, 4000) || typeof v.run !== "function" || out.some(x => x.head === v.head)) continue;
        out.push({id: e.id, head: v.head, sys: v.sys.trim(), run: r => { try { const t = v.run(r); return typeof t === "string" && t ? t : null; } catch (err) { log(`${e.id}: ${v.head}: ${err.message}`); return null; } }});
      } catch (err) { log(`${e.id}: routeVerdict: ${err.message}`); }
    }
    return out;
  }
  const each = (fn, why) => { for (const e of list()) { if (!e.inst || typeof e.inst[fn] !== "function") continue; try { e.inst[fn](why); } catch (err) { log(`${e.id}: ${fn}: ${err.message}`); } } };

  return {load, list, get, view, patch, handle, installed, extra, states, stateOf, statusOf, isOn, heavy, stateDir, chatKind, routeVerdicts,
    startupCleanup: () => each("startupCleanup"), sweep: () => each("sweep"), stop: why => each("stop", why), extend: fn => { extraOf = fn; }};
}
