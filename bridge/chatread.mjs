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
