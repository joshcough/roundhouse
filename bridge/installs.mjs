// bridge/installs.mjs: when a new version of an app goes on a device (to-do #3300, docs/installs.md). The person picks it
// in Settings > General > New versions: right away (the default, as before this file), a button on the Work tab, or only
// when they say so; with an exception per app and device, and a pause that ends by itself. An install script asks first
// (--install-ask: go or wait) and says when it is done (--install-done), so the choice holds whoever runs the script.
// The bridge keeps the choice and the list of what waits; the board words both (Component.Installs).
//   <state>/installs.json: {when, except: [{app, device, when}], pauseUntil, ready: [entry], known: [{app, device, version, at}]}
//   entry: {id, app, device, version, at (since when it waits), auto? (only a pause holds it: it goes on after it),
//   goAt? (the person said install, or its pause ended)}
//   <state>/install-hold: the older hold, one line "until=<ISO time|never> reason=<words>": counts as a pause while it lasts.
// Pure apart from node:fs; every function takes the state and the time.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const INSTALLS_FILE = "installs.json", INSTALL_HOLD_FILE = "install-hold", INSTALLS_BODY_MAX = 16 * 1024;
export const WHEN = ["now", "button", "ask"]; // right away | a button on the Work tab | only when the person says so
export const GO_MS = 60 * 60000;              // how long "install it" lasts for a script that has not asked yet
export const PAUSE_MAX_MS = 8 * 24 * 3600000, READY_MAX = 100, KNOWN_MAX = 100;
export const WAIT_EXIT = 75;                  // --install-ask's exit code for "wait" (EX_TEMPFAIL): never 1, which a broken script gives too

const fail = (code, message) => Object.assign(new Error(message), {code});
const isObj = v => !!v && typeof v === "object" && !Array.isArray(v);
const one = (v, n = 60) => String(v == null ? "" : v).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ").replace(/["\u201c\u201d]/g, "'").replace(/\s+/g, " ").trim().slice(0, n);
const same = (a, b) => a.toLowerCase() === b.toLowerCase();
const pair = (app, device) => x => same(x.app, app) && same(x.device, device);
export const installId = (app, device) => crypto.createHash("sha256").update(JSON.stringify([app.toLowerCase(), device.toLowerCase()])).digest("hex").slice(0, 12);

export function installsLoad(dir) {
  let j; try { j = JSON.parse(fs.readFileSync(path.join(dir, INSTALLS_FILE), "utf8")); } catch { j = {}; }
  if (!isObj(j)) j = {};
  const rows = (v, ok = () => true) => (Array.isArray(v) ? v : []).filter(x => isObj(x) && typeof x.app === "string" && typeof x.device === "string" && ok(x));
  return {when: WHEN.includes(j.when) ? j.when : "now", except: rows(j.except, x => WHEN.includes(x.when)), pauseUntil: +j.pauseUntil || 0, ready: rows(j.ready, x => typeof x.id === "string"), known: rows(j.known)};
}
export function installsSave(dir, st) {
  const f = path.join(dir, INSTALLS_FILE);
  fs.mkdirSync(dir, {recursive: true});
  fs.writeFileSync(f + ".tmp", JSON.stringify({...st, ready: st.ready.slice(-READY_MAX), known: st.known.slice(-KNOWN_MAX)}, null, 1) + "\n", {mode: 0o600});
  fs.renameSync(f + ".tmp", f);
}

// The hold file → {until (ms, null: no end), why} while it holds, else null. A line with no time it can read holds with
// no end: a hold somebody wrote is never dropped because of its spelling.
export function holdRead(dir, now) {
  let s; try { s = fs.readFileSync(path.join(dir, INSTALL_HOLD_FILE), "utf8"); } catch { return null; }
  const t = Date.parse((/(?:^|\s)until=(\S+)/.exec(s) || [])[1] || ""), until = Number.isFinite(t) ? t : null;
  if (until != null && until <= now) return null;
  return {until, why: one((/(?:^|\s)reason=(.*?)(?=\s+(?:msg|until)=|$)/m.exec(s) || [])[1], 80)};
}
export const holdEnd = dir => { try { fs.unlinkSync(path.join(dir, INSTALL_HOLD_FILE)); } catch { /* none */ } };

export const whenFor = (st, app, device) => (st.except.find(pair(app, device)) || st).when;
// The pause that holds now: the one from the board or the hold file, whichever lasts longer; null when none does.
export function pauseNow(st, hold, now) {
  const own = st.pauseUntil > now ? {until: st.pauseUntil, why: ""} : null;
  if (!own || !hold) return own || hold || null;
  return hold.until == null || hold.until > own.until ? hold : own;
}

const named = b => {
  const app = one(b && b.app), device = one(b && b.device), version = one(b && b.version);
  if (!app || !device) throw fail(400, "name the app and the device");
  return {app, device, version};
};
const know = (st, x) => { const k = st.known.find(pair(x.app, x.device)); if (k) return k; const n = {app: x.app, device: x.device, version: "", at: 0}; st.known.push(n); return n; };

// An install script asks: {go, why}. What waits is recorded (one entry an app and device: a newer version takes the
// older one's place). why: "now" | "told" | "paused" | "button" | "ask".
export function installAsk(st, b, hold, now) {
  const x = named(b), id = installId(x.app, x.device), at = st.ready.findIndex(r => r.id === id), had = st.ready[at];
  if (!x.version) throw fail(400, "name the version");
  know(st, x);
  if (had && had.goAt && now - had.goAt < GO_MS) { Object.assign(had, {version: x.version}); return {go: true, why: "told", pause: null}; }
  const pause = pauseNow(st, hold, now), when = whenFor(st, x.app, x.device);
  if (!pause && when === "now") { if (had) Object.assign(had, {version: x.version, goAt: now}); return {go: true, why: "now", pause: null}; }
  const entry = {id, app: x.app, device: x.device, version: x.version, at: had && had.version === x.version ? had.at : now, ...(when === "now" ? {auto: true} : {})};
  if (had) st.ready[at] = entry; else st.ready.push(entry);
  return {go: false, why: pause ? "paused" : when, pause};
}
// It went on: no longer waiting, unless a newer version was put in line meanwhile that nobody was told to install.
export function installDone(st, b, now) {
  const x = named(b), id = installId(x.app, x.device);
  Object.assign(know(st, x), {version: x.version, at: now});
  st.ready = st.ready.filter(r => r.id !== id || (!!x.version && r.version !== x.version && !r.goAt));
}
// The person said install these (ids from the list): marked, and answered for the line to Claude. One already told is
// told again (its first try did not go on).
export function installTell(st, ids, now) {
  if (!Array.isArray(ids) || !ids.length || ids.length > READY_MAX || !ids.every(i => typeof i === "string")) throw fail(400, "install: the ids of what to install");
  const rows = st.ready.filter(r => ids.includes(r.id));
  if (!rows.length) throw fail(404, "none of these is waiting any more");
  for (const r of rows) r.goAt = now;
  return rows;
}
// They said it in the chat (--install-go [app] [--device]): the ones that match, all of them with no name.
export function installGo(st, b, now) {
  const app = one(b && b.app), device = one(b && b.device);
  const rows = st.ready.filter(r => (!app || same(r.app, app)) && (!device || same(r.device, device)));
  for (const r of rows) r.goAt = now;
  return rows;
}
// What only a pause held (it would have gone on right away): due once the pause is over. Marked, for the line to Claude.
// What waited for a tap keeps waiting for it when the choice becomes "right away": a tap in Settings never closes apps.
export function installsDue(st, hold, now) {
  if (pauseNow(st, hold, now)) return [];
  const rows = st.ready.filter(r => r.auto && !r.goAt && whenFor(st, r.app, r.device) === "now");
  for (const r of st.ready) delete r.auto;
  for (const r of rows) r.goAt = now;
  return rows;
}

// A change from the board: {when} | {app, device, when: null ends the exception} | {pauseUntil: ms, 0 ends any pause}.
// Answers {endHold: true} when the hold file is to go too.
export function installsChange(st, b, now) {
  if (!isObj(b)) throw fail(400, "a change is a JSON object");
  if ("pauseUntil" in b) {
    const t = b.pauseUntil;
    if (t === 0) { st.pauseUntil = 0; return {endHold: true}; }
    if (!Number.isFinite(t) || t <= now || t > now + PAUSE_MAX_MS) throw fail(400, "a pause ends at a time within the next 8 days");
    st.pauseUntil = Math.round(t);
    for (const r of st.ready) if (r.goAt) { delete r.goAt; r.auto = true; } // told before the pause and not on yet: waits with the rest
    return {};
  }
  if ("app" in b || "device" in b) {
    const x = named(b);
    if (b.when !== null && !WHEN.includes(b.when)) throw fail(400, "when: " + WHEN.join(", ") + " or null");
    st.except = st.except.filter(e => !pair(x.app, x.device)(e));
    if (b.when !== null) st.except.push({app: x.app, device: x.device, when: b.when});
    if (st.except.length > KNOWN_MAX) throw fail(400, "too many exceptions");
    return {};
  }
  if (!WHEN.includes(b.when)) throw fail(400, "when: " + WHEN.join(", "));
  st.when = b.when; return {};
}

// What the boards read (GET /v1/watchers `installs`): plain records, no words.
export function installsView(st, hold, now) {
  return {when: st.when, except: st.except, pause: pauseNow(st, hold, now), known: st.known,
    ready: st.ready.map(({id, app, device, version, at, goAt}) => ({id, app, device, version, at, ...(goAt ? {goAt} : {}), when: whenFor(st, app, device)}))};
}

// ---- words for Claude and for scripts (the CLI and the watcher line)
export const NAMED_MAX = 20;
const name = r => `${r.app} ${r.version} on ${r.device}`;
// The one line to the main session. why: "tap" (he tapped Install) | "due" (a pause ended).
export const installLine = (rows, why) => `INSTALL NOW: ${rows.slice(0, NAMED_MAX).map(name).join("; ")}${rows.length > NAMED_MAX ? `; and ${rows.length - NAMED_MAX} more (--installs lists them)` : ""}. ${why === "tap" ? "The user tapped Install" : "The pause is over"}: run each one's install script.`;
const until = (p, clock) => p.until == null ? "until the user ends the pause" : "until " + clock(p.until);
export function askText(r, clock) {
  if (r.go) return r.why === "told" ? "go: the user said to install it" : "go";
  return "wait: " + (r.why === "paused" ? "installs are paused " + until(r.pause, clock) : r.why === "button" ? "it is on the Work tab with an Install button" : "it goes on when the user says so") + ". It is on the list; an INSTALL NOW line says when.";
}
export function installsText(v, clock) {
  const words = {now: "right away", button: "with a button", ask: "only when the user says so"};
  return [`New versions go on ${words[v.when]}${v.pause ? "; paused " + until(v.pause, clock) + (v.pause.why ? " (" + v.pause.why + ")" : "") : ""}.`,
    ...v.except.map(e => `  ${e.app} on ${e.device}: ${words[e.when]}`),
    v.ready.length ? "Waiting:" : "Nothing waits.", ...v.ready.map(r => `  ${name(r)}, since ${clock(r.at)}${r.goAt ? ", told to install " + clock(r.goAt) : ""}`)].join("\n");
}
