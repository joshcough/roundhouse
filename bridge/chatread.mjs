// bridge/chatread.mjs: the app icon's badge is his unread chat notes (to-do #2424). The board keeps when he last saw the
// chat (seenNoteT: the newest note's time while Chat was on screen) and sends it with POST /v1/board/seen {t}; the bridge
// keeps the newest such time per app, so reading on any device (the Mac's board, the iPad, the iPhone) clears the badge
// everywhere. The count is the board's own (board/src/Component/ChatHelpers.purs unseen): the app's notes that are not
// routine, newer than the mark. The bridge only counts its own notes against the time it was sent; no view logic.
// <state>/chat-read.json {"apps": {<app id>: ms}} (mode 600). A file that does not parse: nothing read yet.
// Pure: node:fs and node:path only.
import fs from "node:fs";
import path from "node:path";

export const CHAT_READ_FILE = "chat-read.json";
export const CHAT_READ_BODY_MAX = 256;
const fail = (code, message) => Object.assign(new Error(message), {code});

function read(dir) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(dir, CHAT_READ_FILE), "utf8"));
    if (j && j.apps && typeof j.apps === "object" && !Array.isArray(j.apps))
      return Object.fromEntries(Object.entries(j.apps).filter(([, t]) => Number.isFinite(t) && t >= 0));
  } catch { /* none yet */ }
  return {};
}

// → the app's read mark (ms), 0 when he never read it here.
export const chatReadLoad = (dir, app) => read(dir)[app] || 0;

// A change {t} → the time, or an error with its status. A time in the future (a bad clock) is held to now.
export function chatReadChange(body, now = Date.now()) {
  if (!body || typeof body !== "object" || Array.isArray(body) || !Number.isFinite(body.t) || body.t < 0) throw fail(400, "a change is {t: <the newest note's time he saw, ms>}");
  return Math.min(body.t, now);
}

// Moves the app's mark forward to t (never back: another device that saw less does not raise the badge again) → the mark now.
export function chatReadSave(dir, app, t) {
  const m = read(dir);
  if ((m[app] || 0) >= t) return m[app] || 0;
  m[app] = t;
  fs.mkdirSync(dir, {recursive: true});
  const file = path.join(dir, CHAT_READ_FILE), tmp = file + "." + process.pid + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify({apps: m}) + "\n", {mode: 0o600});
  fs.renameSync(tmp, file);
  return t;
}

// The badge: the app's notes he has not seen (not routine, newer than the mark). appOf: the bridge's app id of a row.
export function chatUnread(notes, app, mark, appOf = a => a) {
  let n = 0;
  for (const x of notes || []) if (x && appOf(x.app) === app && !x.routine && +x.t > mark) n++;
  return n;
}

// ---- the trace (to-do #3415): what the read mark and the icon's number did, one log line each, so "the number is wrong"
// is answered from facts. Note numbers, a device's kind and counts only: never a message's words, never a device's name.
const when = at => new Date(at).toISOString();
const upTo = (notes, app, t, appOf) => { let n = null; for (const x of notes || []) if (x && appOf(x.app) === app && +x.t <= t && (!n || +x.t >= +n.t)) n = x; return n ? "#" + n.id : "none"; };

// The mark moved from `was` to `mark` by `who` ("iPad", "Web").
export const readLine = ({at, app, who, notes, was, mark, appOf = a => a}) =>
  `chat read [${app}] ${when(at)} by ${who || "unknown"}: note ${upTo(notes, app, was, appOf)} -> ${upTo(notes, app, mark, appOf)}, unread ${chatUnread(notes, app, was, appOf)} -> ${chatUnread(notes, app, mark, appOf)}`;

// What the app says once a visit with its status read (?icon=<the number its icon showed as it came up>&set=<the last
// number it put there itself>): → {icon, set} (set null: it never set one), or null when it says nothing or nonsense.
export function iconSaid(q) {
  const n = k => { const v = q.get(k); return v !== null && /^\d{1,5}$/.test(v) ? +v : null; };
  const icon = n("icon");
  if (icon === null) return null;
  const o = {icon, set: n("set")}, how = q.get("how"), notes = q.get("notes");
  if (how !== "wake" && how !== "open") return o; // an app from before to-do #3668
  // #3668, who set it: the number read right after the app's own last one, the minutes since, how the app came up, a new
  // process or build, the other Macs it knows, and each notification with a number ("d15-3F2A-o-32", Push.swift).
  const said = (notes || "").split(",").map(x => /^([dw])(\d{1,5})-([A-Za-z0-9]{1,4})-([lo])-(\d{1,5})$/.exec(x)).filter(Boolean).slice(0, 5);
  return {...o, how, back: n("back"), ago: n("ago"), macs: n("macs"), reg: n("reg"), unreg: n("unreg"), still: n("still"), kept: n("kept"), fresh: q.get("fresh") === "1", build: q.get("build") === "1",
    notes: notes === null ? null : said.map(m => ({waiting: m[1] === "w", n: +m[2], from: m[3], live: m[4] === "l", ago: +m[5]}))};
}
const iconWho = o => !o.how ? "" : "; " + [
  o.how === "wake" ? "iOS woke the closed app" : "he opened it",
  o.ago === null ? "" : `set ${o.ago} min ago` + (o.back === null ? ", not read back" : `, read back ${o.back} at once`),
  o.fresh ? "new process" : "same process", o.build ? "new build" : "same build",
  o.macs === null ? "" : `${o.macs} other Mac${o.macs === 1 ? "" : "s"}`,
  // #3829: did unregistering with Apple take, and did an unknown Mac's number come after it all the same?
  o.reg == null ? "" : "registered with Apple: " + (o.reg ? "yes" : "no") + ", " + (o.unreg === null ? "never unregistered" : `unregistered ${o.unreg} min ago` +
    (o.still === null ? "" : o.still ? " (iOS still said registered)" : " (iOS said it is off)") +
    (!o.notes ? "" : o.notes.some(x => !x.live && !x.waiting && x.ago < o.unreg) ? ", a number from another Mac came AFTER that" : ", no number from another Mac since")),
  o.reg == null ? "" : o.kept === null ? "no own number held on the icon" : `own number held on the icon every minute: ${o.kept}`,
  !o.notes ? "" : "notifications with a number: " + (o.notes.map(x => `${x.n} from ${x.from}${x.live ? " (live Mac)" : " (not the live Mac)"} ${x.waiting ? "waiting" : x.ago + " min ago"}`).join(", ") || "none"),
].filter(Boolean).join("; ");
export const iconLine = ({at, app, who, icon, set, unread, ...more}) =>
  `icon [${app}] ${when(at)} ${who || "unknown"}: showed ${icon} as the app came up, the app itself last set ${set === null ? "nothing" : set}, unread now ${unread}` + (set !== null && icon !== set ? " (NOT the app's number: something else set it)" : "") + iconWho(more);

// The number each device was last told: say(device, n) → a line when it changed, else "".
export function toldTrace(max = 50) {
  const last = new Map();
  return (key, {at, app, who, unread}) => {
    const was = last.get(key);
    if (was === unread) return "";
    last.delete(key); last.set(key, unread);
    if (last.size > max) last.delete(last.keys().next().value);
    return `icon [${app}] ${when(at)} ${who || "unknown"}: told ${unread} unread` + (was === undefined ? "" : ` (was ${was})`);
  };
}
