// bridge/repeat.mjs: flags a chat message of his that repeats one he sent in the last day, and names the device on an
// install ask (to-do #2448). He sent the same "install the latest app" three times from his iPhone; each time the AI read
// "the app" as another app and gave the same wrong answer. The bridge sees the repeat (it holds the rows), so it says so:
// terminalAdd stores repeatOf (the earlier row ids) on the row, and tools/ear-core.mjs prints the REPEAT and DEVICE lines.
// Pure functions only, so tests call them directly.

import {withoutShotFrom} from "./shot-lines.mjs";
import {cleanName} from "../views/origin.mjs";

export const REPEAT_WINDOW_MS = 24 * 3600 * 1000;
export const REPEAT_MIN_WORDS = 3; // "ok", "yes please": short texts repeat all the time and mean nothing by it
export const REPEAT_OVERLAP = 0.85; // token-set overlap (Jaccard) that counts as the same ask
export const REPEAT_MAX_IDS = 5;

// lower case, punctuation gone, spaces collapsed: "Install the latest app, on Mac app." -> "install the latest app on mac app"
export const normalizeText = s => String(s == null ? "" : s).toLowerCase().replace(/[’']/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
// story #512: where a screenshot is from is not his words, and a picture with no words asks nothing twice
const words = s => { const t = withoutShotFrom(s), n = /^\(screenshot only\)\n/.test(t) ? "" : normalizeText(t); return n ? n.split(" ") : []; };

// true when b says what a says: the same normalized text, or token sets overlapping at least REPEAT_OVERLAP.
// Never for a text under REPEAT_MIN_WORDS words.
export function sameAsk(a, b) {
  const wa = words(a), wb = words(b);
  if (wa.length < REPEAT_MIN_WORDS || wb.length < REPEAT_MIN_WORDS) return false;
  if (wa.join(" ") === wb.join(" ")) return true;
  const sa = new Set(wa), sb = new Set(wb);
  let both = 0;
  for (const w of sa) if (sb.has(w)) both++;
  return both / (sa.size + sb.size - both) >= REPEAT_OVERLAP;
}

// A row the bridge wrote for a tap on the board, not words he typed (to-do #2476): a step tick, an option pick or an
// input value ("ticked", "ticked: "Done"") and "sent back to Claude" all carry replyTo.step. The same tap twice is no
// repeated ask, so such a row never gets a REPEAT line and never counts as the earlier ask.
// `tap`: a whole message a button wrote (the board's install notice, to-do #3047).
export const tapRow = r => !!(r && (r.tap === true || (r.replyTo && typeof r.replyTo === "object" && r.replyTo.step)));

// The ids of his earlier rows (no kind: his own words; taps skipped) within REPEAT_WINDOW_MS of now that say the same as
// text, oldest first, at most REPEAT_MAX_IDS (the newest kept).
export function repeatsOf(text, rows, now = Date.now()) {
  if (words(text).length < REPEAT_MIN_WORDS) return [];
  const ids = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r || r.kind || tapRow(r) || !(+r.id > 0)) continue;
    const t = +r.t || +r.receivedAt || 0;
    if (!t || now - t > REPEAT_WINDOW_MS || t > now) continue;
    if (sameAsk(text, r.text)) ids.push(+r.id);
  }
  return ids.sort((x, y) => x - y).slice(-REPEAT_MAX_IDS);
}

export const repeatLine = ids => `REPEAT of ${ids.map(i => "#" + i).join(", ")}: your answer to it did not land; read it again for what he means, and use the device tag.`;

// An install-type ask that names no app: "install", "the app", "latest app". Names in BRIDGE_APP_NAMES (comma list,
// empty by default) count as naming an app, so "install Tuner" gets no DEVICE line once Tuner is listed there.
const INSTALL_RE = /\b(?:re)?install(?:s|ed|ing)?\b|\b(?:the|latest|newest|new|my) app\b/;
export function appNames(env = process.env) {
  return String(env.BRIDGE_APP_NAMES || "").split(",").map(s => normalizeText(s)).filter(Boolean).slice(0, 50);
}
export function installAsk(text, env = process.env) {
  const n = normalizeText(text);
  if (!INSTALL_RE.test(n)) return false;
  const padded = ` ${n} `;
  return !appNames(env).some(name => padded.includes(` ${name} `));
}
// "iPhone" / "iPad" from a row's origin label, else ""
export function handDevice(origin) {
  const l = origin && typeof origin === "object" ? String(origin.label || "") : "";
  return /^ipad/i.test(l) ? "iPad" : /^iphone/i.test(l) ? "iPhone" : "";
}
export function deviceLine(m, env = process.env) {
  if (m && m.tap === true) return ""; // a button's message names the app and the device itself
  const dev = handDevice(m && m.origin);
  if (!dev || !installAsk(m.text, env)) return "";
  const app = cleanName(m.origin.appName, 40); // story #625: the app he wrote it in; an older one does not say
  return `DEVICE: sent from ${app ? app + " on " : ""}${dev}; "the app" means ${app || "Roundhouse"} on that device.`;
}
