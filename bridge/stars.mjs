// bridge/stars.mjs: his starred chat messages (story #212). One tap stars any message in the board's thread, his
// ("msg", a terminal row) or Claude's ("note", an inbox note); the same tap again takes it off. Stars live on the
// bridge, so every board and app of this bridge shows the same ones, and they survive a restart.
// <state>/board-stars.json {"stars": [{kind, id, app, t, at, from, text}]} (mode 600). A file that does not parse: none.
// Each star keeps the message's time and its words (cut), so the Starred list still shows a message the inbox or the
// queue has since dropped (and a device-kept history, story #213, can match it by kind + id).
// Pure: node:fs and node:path only.
import fs from "node:fs";
import path from "node:path";

export const STARS_FILE = "board-stars.json";
export const STARS_BODY_MAX = 1024;
export const STARS_MAX = 1000;
export const STAR_TEXT_MAX = 2000;
export const STAR_KINDS = ["msg", "note"];
const fail = (code, message) => Object.assign(new Error(message), {code});
export const starKey = (kind, id) => kind + ":" + id;

const okStar = s => s && STAR_KINDS.includes(s.kind) && Number.isInteger(s.id) && s.id > 0 && typeof s.at === "number" && typeof s.t === "number";

// → every star, oldest starred first
export function starsLoad(dir) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(dir, STARS_FILE), "utf8"));
    if (j && Array.isArray(j.stars)) return j.stars.filter(okStar);
  } catch { /* none yet */ }
  return [];
}

// A change {kind: "msg" | "note", id, on: true | false} → {kind, id, on}, or an error with its status.
export function starChange(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw fail(400, "a star is {kind: \"msg\" | \"note\", id, on: true | false}");
  if (!STAR_KINDS.includes(body.kind)) throw fail(400, "kind is \"msg\" (your message) or \"note\" (Claude's)");
  if (!Number.isInteger(body.id) || body.id < 1 || body.id > 999999999) throw fail(400, "id is the message's number");
  if (typeof body.on !== "boolean") throw fail(400, "on is true (star it) or false (take the star off)");
  return {kind: body.kind, id: body.id, on: body.on};
}

// Puts one star on or takes it off (past STARS_MAX the oldest star goes) → the list now. `msg` is what the bridge
// holds of that message: {app, t, from, text}.
export function starSet(dir, {kind, id, on}, msg, now = Date.now()) {
  const was = starsLoad(dir), key = starKey(kind, id);
  let list = was.filter(s => starKey(s.kind, s.id) !== key);
  if (on) {
    const old = was.find(s => starKey(s.kind, s.id) === key);
    const m = msg || {};
    list.push({kind, id, app: String(m.app || ""), t: +m.t || 0, at: old ? old.at : now, from: String(m.from || (kind === "msg" ? "you" : "terminal")), text: String(m.text || "").slice(0, STAR_TEXT_MAX)});
  }
  list = list.slice(-STARS_MAX);
  fs.mkdirSync(dir, {recursive: true});
  const file = path.join(dir, STARS_FILE), tmp = file + "." + process.pid + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify({stars: list}) + "\n", {mode: 0o600});
  fs.renameSync(tmp, file);
  return list;
}

// The keys starred in one app's thread (boardThread marks those rows starred: true).
export const starKeys = (list, app) => new Set(list.filter(s => s.app === app).map(s => starKey(s.kind, s.id)));

// GET /v1/board/stars: one app's stars, newest message first, each with its time and its first words (the words the
// bridge holds now, else the ones kept when it was starred). `live`: (kind, id) → {text} or null.
export const STAR_SNIPPET_MAX = 280;
// A list line's words: Markdown's marks off (bold, code ticks, a link's address, a heading's or a list item's mark), on one line.
export const plainWords = t => String(t)
  .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/```[a-z]*\n?/gi, "").replace(/(\*\*|__|`)/g, "")
  .replace(/^\s{0,3}(#{1,6}\s+|[-*+]\s+|>\s?)/gm, "").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
export function starsView(list, app, live) {
  return list.filter(s => s.app === app).map(s => {
    const now = live ? live(s.kind, s.id) : null;
    const text = plainWords(String(now && typeof now.text === "string" ? now.text : s.text));
    return {kind: s.kind, id: s.id, t: s.t, at: s.at, from: s.from, text: text.length > STAR_SNIPPET_MAX ? text.slice(0, STAR_SNIPPET_MAX - 1) + "…" : text, ...(now ? {} : {gone: true})};
  }).sort((a, b) => b.t - a.t || b.id - a.id);
}
