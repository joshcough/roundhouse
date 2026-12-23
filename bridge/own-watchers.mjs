// bridge/own-watchers.mjs: your own watchers (story #432, docs/own-watchers.md). A person adds a watcher of their own in
// Settings > Watchers: a name, a command and how often to run it. It is kept in <state>/watchers.json under "own" and run by
// the bridge's scheduler (bridge/watchers.mjs watcherScheduler, a lane of its own, so a slow script never holds up the
// built-in watchers) with the built-in protocol: one pass per run; its last stdout line is the result
// `WATCHER-RESULT {"rows": [...], "note": "...", "lines": [...]}` (a bare JSON object on the last line counts too).
// Pure: node:path and node:os only.
//   - the command is split into words here (quotes and backslashes as a shell would, nothing else: no $, no globs, no
//     pipes) and run as that argv with no shell, as the user, niced, in the home folder, killed by group past its time limit
//   - adding a watcher or changing its command is the Mac's own board's (or a process on this Mac); a paired app's board
//     may only switch one on or off (server.mjs, actor rule "own-watcher-switch")
import os from "node:os";

export const OWN_PREFIX = "own-";
export const OWN_MAX = 20, OWN_NAME_MAX = 60, OWN_COMMAND_MAX = 1000, OWN_WORDS_MAX = 64;
export const OWN_EVERY_MIN_S = 60, OWN_EVERY_MAX_S = 24 * 3600, OWN_EVERY_DEFAULT_S = 900;
export const OWN_TIMEOUT_MIN_S = 5, OWN_TIMEOUT_MAX_S = 600, OWN_TIMEOUT_DEFAULT_S = 60;
export const OWN_GROUP = "own";
export const OWN_ID = /^own-[a-z0-9][a-z0-9-]{0,35}$/;
export const OWN_KEYS = ["name", "command", "everySec", "timeoutSec", "on"];
export const isOwnId = id => OWN_ID.test(String(id));

const fail = (code, message) => Object.assign(new Error(message), {code});
const isObj = v => !!v && typeof v === "object" && !Array.isArray(v);
const oneLine = s => String(s == null ? "" : s).replace(/\s+/g, " ").trim();

// A command line → its words, the way a shell splits them and no further: 'single' and "double" quotes, a backslash
// escapes the next character (inside double quotes only before " \ $ or a backtick), and a word that starts with ~/ (or
// is ~) starts at home. Nothing is expanded. A shell character outside quotes (| ; & > < $ or a backtick) is refused
// (UI review: "echo hi | wc" saved and ran as echo's words, looking fine): there is no shell, so say so; quoted or
// after a backslash it is a plain character. Throws a 400 naming what is wrong.
export function ownArgv(command, home = os.homedir()) {
  const s = String(command == null ? "" : command);
  if (/[\0\r\n]/.test(s)) throw fail(400, "the command is one line");
  const words = [];
  let cur = "", inWord = false, quote = "", i = 0, tilde = false;
  const end = () => { if (inWord) { words.push(tilde ? home + cur.slice(1) : cur); } cur = ""; inWord = false; tilde = false; };
  for (; i < s.length; i++) {
    const c = s[i];
    if (quote === "'") { if (c === "'") quote = ""; else cur += c; continue; }
    if (quote === "\"") {
      if (c === "\"") quote = "";
      else if (c === "\\" && i + 1 < s.length && "\"\\$`".includes(s[i + 1])) cur += s[++i];
      else cur += c;
      continue;
    }
    if (c === " " || c === "\t") { end(); continue; }
    if ("|;&><$`".includes(c)) throw fail(400, `the command has ${c} outside quotes, and there is no shell here: pipes, ;, &&, > and $VARIABLES do not work. Put the command in a script and run the script (or quote the ${c} if you mean it as it is)`);
    if (!inWord) { inWord = true; tilde = c === "~" && (i + 1 >= s.length || s[i + 1] === "/" || s[i + 1] === " " || s[i + 1] === "\t"); }
    if (c === "'" || c === "\"") { quote = c; continue; }
    if (c === "\\") { if (i + 1 < s.length) cur += s[++i]; continue; }
    cur += c;
  }
  if (quote) throw fail(400, "the command has a " + (quote === "'" ? "single" : "double") + " quote that is never closed");
  end();
  if (!words.length || !words[0]) throw fail(400, "the command is empty");
  if (words.length > OWN_WORDS_MAX) throw fail(400, `the command has more than ${OWN_WORDS_MAX} words`);
  return words;
}

// An id from a name: own-<words of it>, unique among taken.
export function ownIdFor(name, taken) {
  const base = OWN_PREFIX + (String(name).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30).replace(/-+$/, "") || "watcher");
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) { const id = base + "-" + n; if (!taken.has(id)) return id; }
}

// One watcher, checked; a bad field throws a 400 naming it. {id, name, command, everySec, timeoutSec, on}.
export function ownCheck(w, home = os.homedir()) {
  if (!isObj(w)) throw fail(400, "a watcher of your own is {name, command, everySec?, timeoutSec?, on?}");
  const id = String(w.id == null ? "" : w.id);
  if (!OWN_ID.test(id)) throw fail(400, "the watcher's id is own- and lower case letters, digits or -");
  const name = oneLine(w.name);
  if (!name) throw fail(400, "give the watcher a name");
  if ([...name].length > OWN_NAME_MAX) throw fail(400, `the name is at most ${OWN_NAME_MAX} characters`);
  if (typeof w.command !== "string") throw fail(400, "type the command to run");
  const command = w.command.trim();
  if (!command) throw fail(400, "type the command to run");
  if (command.length > OWN_COMMAND_MAX) throw fail(400, `the command is at most ${OWN_COMMAND_MAX} characters`);
  ownArgv(command, home);
  const num = (k, lo, hi, def, what) => {
    if (w[k] == null) return def;
    const n = +w[k];
    if (!Number.isInteger(n) || n < lo || n > hi) throw fail(400, what);
    return n;
  };
  const everySec = num("everySec", OWN_EVERY_MIN_S, OWN_EVERY_MAX_S, OWN_EVERY_DEFAULT_S, `how often is every 1 minute to 24 hours (everySec ${OWN_EVERY_MIN_S} to ${OWN_EVERY_MAX_S})`);
  const timeoutSec = num("timeoutSec", OWN_TIMEOUT_MIN_S, OWN_TIMEOUT_MAX_S, OWN_TIMEOUT_DEFAULT_S, `the time limit is ${OWN_TIMEOUT_MIN_S} seconds to 10 minutes (timeoutSec ${OWN_TIMEOUT_MIN_S} to ${OWN_TIMEOUT_MAX_S})`);
  if (w.on != null && typeof w.on !== "boolean") throw fail(400, "on is true or false");
  return {id, name, command, everySec, timeoutSec, on: w.on === true};
}

// watchers.json's "own" list, checked (ids unique, at most OWN_MAX). Absent → [].
export function ownListCheck(list, home = os.homedir()) {
  if (list == null) return [];
  if (!Array.isArray(list)) throw fail(400, "own is a list of watchers");
  if (list.length > OWN_MAX) throw fail(400, `at most ${OWN_MAX} watchers of your own`);
  const out = [], ids = new Set();
  for (const w of list) {
    const c = ownCheck(w, home);
    if (ids.has(c.id)) throw fail(400, "two watchers of your own have the id " + c.id);
    ids.add(c.id); out.push(c);
  }
  return out;
}

// A new watcher from the board's form: {name, command, everySec?, timeoutSec?, on?} (on by default). Answers the new list
// and the new id. reserved: ids that are taken elsewhere (none today: built-in ids never start with own-).
const sameName = (list, name, id) => { const n = oneLine(name).toLowerCase(); const o = list.find(w => w.id !== id && w.name.toLowerCase() === n); if (o) throw fail(409, `you already have a watcher called "${o.name}"`); };
export function ownAdd(list, body, home = os.homedir()) {
  if (!isObj(body)) throw fail(400, "a watcher of your own is {name, command, everySec?, timeoutSec?, on?}");
  for (const k of Object.keys(body)) if (!OWN_KEYS.includes(k)) throw fail(400, JSON.stringify(k.slice(0, 40)) + " is not a setting of a watcher (" + OWN_KEYS.join(", ") + ")");
  if (list.length >= OWN_MAX) throw fail(409, `you have ${OWN_MAX} watchers of your own, the most there can be; delete one first`);
  sameName(list, body.name, null);
  const id = ownIdFor(oneLine(body.name), new Set(list.map(w => w.id)));
  const w = ownCheck({on: true, ...body, id}, home);
  return {list: [...list, w], id};
}

// A change to one: any of OWN_KEYS. Answers the new list.
export function ownPatch(list, id, patch, home = os.homedir()) {
  const i = list.findIndex(w => w.id === id);
  if (i < 0) throw fail(404, "no watcher of your own named " + JSON.stringify(String(id).slice(0, 40)));
  if (!isObj(patch)) throw fail(400, "a change is {name?, command?, everySec?, timeoutSec?, on?}");
  for (const k of Object.keys(patch)) if (!OWN_KEYS.includes(k)) throw fail(400, JSON.stringify(k.slice(0, 40)) + " is not a setting of a watcher (" + OWN_KEYS.join(", ") + ")");
  const w = ownCheck({...list[i], ...patch, id}, home);
  sameName(list, w.name, id);
  return list.map((x, j) => j === i ? w : x);
}

export function ownDelete(list, id) {
  if (!list.some(w => w.id === id)) throw fail(404, "no watcher of your own named " + JSON.stringify(String(id).slice(0, 40)));
  return list.filter(w => w.id !== id);
}

// The scheduler's table rows for them (bridge/watchers.mjs WATCHER_TABLE's shape): each is a row watcher (`rows`) of its
// own (`own`), in the "own" group, with its settings inline (cfg) and its command.
export const ownTable = list => (list || []).map(w => ({id: w.id, label: w.name, group: OWN_GROUP, everySec: w.everySec, timeoutSec: w.timeoutSec, rows: true, own: true, command: w.command, cfg: {on: w.on, everySec: w.everySec}}));

// The result of a pass with no WATCHER-RESULT line: its last stdout line when that is a JSON object with rows (the bare
// form of the same protocol), else null. parse: bridge/watchers.mjs watcherResultParse.
export function ownBareResult(out, parse) {
  const last = String(out || "").split("\n").map(l => l.trim()).filter(Boolean).pop() || "";
  if (!last.startsWith("{")) return null;
  return parse("WATCHER-RESULT " + last);
}
