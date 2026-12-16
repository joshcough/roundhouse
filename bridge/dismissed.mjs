// bridge/dismissed.mjs: the board's dismissed "Just finished" rows (to-do #1039): a row he sent away with Dismiss leaves
// Now's Just finished group on every board of this bridge (the Mac's, the app's, a phone's); it stays under Finished.
// Served on GET /v1/watchers as host.dismissedFinished (the boards already poll it); changed with
// POST /v1/board/dismissed {id} (one row), his own tap only. A row sits in Just finished 10 minutes, so an entry older
// than a day is dropped whenever the list is read or written.
// <state>/board-dismissed.json {"dismissed": {id: ms}} (mode 600). A file that does not parse: none.
// Pure: node:fs and node:path only.
import fs from "node:fs";
import path from "node:path";

export const DISMISSED_FILE = "board-dismissed.json";
export const DISMISSED_BODY_MAX = 1024;
export const DISMISSED_KEEP_MS = 24 * 3600 * 1000;
export const DISMISSED_MAX = 500;
const fail = (code, message) => Object.assign(new Error(message), {code});

function read(dir, now) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(dir, DISMISSED_FILE), "utf8"));
    if (j && j.dismissed && typeof j.dismissed === "object" && !Array.isArray(j.dismissed))
      return Object.fromEntries(Object.entries(j.dismissed).filter(([, at]) => typeof at === "number" && now - at < DISMISSED_KEEP_MS));
  } catch { /* none yet */ }
  return {};
}

// → the dismissed row ids, oldest first
export const dismissedLoad = (dir, now = Date.now()) => Object.entries(read(dir, now)).sort((a, b) => a[1] - b[1]).map(([id]) => id);

// A change {id} → the row id to add, or an error with its status.
export function dismissedChange(body) {
  if (!body || typeof body !== "object" || Array.isArray(body) || typeof body.id !== "string") throw fail(400, "a change is {id: <the row's id>}");
  const id = body.id;
  if (!id || id.length > 200 || /[\u0000-\u001f]/.test(id)) throw fail(400, "not a row id");
  return id;
}

// Adds one id (dropping day-old entries and, past DISMISSED_MAX, the oldest) → the list now.
export function dismissedAdd(dir, id, now = Date.now()) {
  const m = read(dir, now);
  delete m[id]; m[id] = now;
  const keep = Object.entries(m).sort((a, b) => a[1] - b[1]).slice(-DISMISSED_MAX);
  fs.mkdirSync(dir, {recursive: true});
  const file = path.join(dir, DISMISSED_FILE), tmp = file + "." + process.pid + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify({dismissed: Object.fromEntries(keep)}) + "\n", {mode: 0o600});
  fs.renameSync(tmp, file);
  return keep.map(([k]) => k);
}
