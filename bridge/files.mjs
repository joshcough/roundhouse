// Story #277: any file for Claude from the chat.
//
// iPhone and iPad (and a board with no path on this Mac): POST /v1/file?name=<his file's name> with the raw bytes
// (application/octet-stream). The bridge keeps them under <state>/files with a name of its own: a timestamp and an
// extension from KNOWN_EXT, never built from his name (his name is only shown). The bytes are never run, opened or
// parsed here: Claude reads the file by its path, as data. The answer is {path, name, size, line}; line is the one
// "(file: <abs path>, <name>, <size>)" the message carries, built here only, so every client sends the same thing.
//
// The Mac (POST /v1/board/paths, the keyed board only, which is a browser on this Mac): a file dropped from Finder is
// already on the Mac, so nothing is uploaded; the board asks for its absolute path and types it, as the terminal does.
// The path comes from Finder's selection (what he dragged is selected), else from Spotlight (mdfind) by name, size and
// modified time. Both run here, on the bridge's own Mac; neither route is on the relay's list.
import fs from "node:fs";
import path from "node:path";
import {execFile} from "node:child_process";

export const FILE_MAX = 10 * 1024 * 1024, FILES_PER_MIN = 60, /* three full messages, as BOARD_SHOTS_PER_MIN */ FILE_TYPE = "application/octet-stream";
export const FILE_NAME_MAX = 120;

// The extensions a kept file may have, lower case. Anything else is kept as .bin: Claude's Read still opens it.
const KNOWN_EXT = new Set(("pdf txt md markdown rtf csv tsv json jsonl yaml yml toml xml html htm css log ini conf cfg env " +
  "js mjs cjs ts tsx jsx purs hs py rb go rs java kt kts swift m mm c h cc cpp hpp cs php pl lua r sql sh zsh bash fish ps1 " +
  "scala clj ex exs erl elm dart vue svelte gradle properties plist strings diff patch " +
  "png jpg jpeg gif webp heic heif svg bmp tif tiff ico " +
  "zip tar gz tgz bz2 xz 7z rar " +
  "mp3 m4a aac wav aiff aif flac ogg opus mid midi mp4 mov m4v webm " +
  "doc docx xls xlsx ppt pptx key pages numbers odt ods odp epub ics vcf eml").split(" "));

// His file's extension when it is one we know (from the table, never his characters), else "bin".
export function keptExt(name) {
  const m = /\.([A-Za-z0-9]{1,10})$/.exec(String(name || ""));
  const e = m ? m[1].toLowerCase() : "";
  for (const k of KNOWN_EXT) if (k === e) return k;
  return "bin";
}

// The name as shown (and in the line): his last path segment, no control characters, at most FILE_NAME_MAX characters;
// "file" when nothing is left. Round brackets stay: the line's own end is ", <size>)", which a name never ends it early.
export function shownName(raw) {
  let s = String(raw == null ? "" : raw);
  s = s.split(/[\\/]/).pop();
  s = s.replace(/[\x00-\x1f\x7f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim();
  if ([...s].length > FILE_NAME_MAX) s = [...s].slice(0, FILE_NAME_MAX - 1).join("") + "\u2026";
  return s || "file";
}

// 512 B, 12 KB, 2.1 MB.
export function sizeText(n) {
  const b = Math.max(0, Math.floor(+n || 0));
  if (b < 1024) return b + " B";
  if (b < 1024 * 1024) return Math.round(b / 1024) + " KB";
  const mb = b / (1024 * 1024);
  return (mb < 10 ? mb.toFixed(1) : String(Math.round(mb))) + " MB";
}

export const fileLine = (p, name, size) => `(file: ${p}, ${shownName(name)}, ${sizeText(size)})`;
// One such line in a message: path (no comma), name (anything but a newline), size.
export const FILE_LINE_RE = /\(file: (\/[^,\n]*), ([^\n]*), (\d+(?:\.\d)? (?:B|KB|MB))\)/g;

// Keeps the bytes under dir; answers {path, name, size, line}. Two in one millisecond each get their own file.
export function keepFile(dir, buf, rawName, now = new Date()) {
  fs.mkdirSync(dir, {recursive: true, mode: 0o700});
  const stem = now.toISOString().replace(/[:.]/g, "-"), ext = "." + keptExt(rawName);
  for (let i = 0; i < 100; i++) {
    const f = path.join(dir, stem + (i ? "-" + i : "") + ext);
    try { fs.writeFileSync(f, buf, {flag: "wx", mode: 0o600}); const name = shownName(rawName); return {path: f, name, size: buf.length, line: fileLine(f, name, buf.length)}; }
    catch (err) { if (err.code !== "EEXIST") throw err; }
  }
  return null;
}

// ---- the Mac: dropped files' paths

export const PATHS_MAX = 20;
// The board's ask: {files: [{name, size, modified}]} (a dropped File's name, size and lastModified). → {files} or {error}.
export function pathsAsk(b) {
  if (!b || typeof b !== "object" || !Array.isArray(b.files) || !b.files.length) return {error: "say which files: {files: [{name, size, modified}]}"};
  if (b.files.length > PATHS_MAX) return {error: `at most ${PATHS_MAX} files at once`};
  const files = [];
  for (const f of b.files) {
    if (!f || typeof f.name !== "string" || !f.name || f.name.length > 255 || /[\/\x00-\x1f]/.test(f.name) || f.name === "." || f.name === "..") return {error: "a file's name is its name alone"};
    files.push({name: f.name, size: Number.isFinite(+f.size) && +f.size >= 0 ? Math.floor(+f.size) : null, modified: Number.isFinite(+f.modified) && +f.modified > 0 ? +f.modified : null});
  }
  return {files};
}

const statOf = p => { try { return fs.statSync(p); } catch { return null; } };
// Does this path look like the dropped file: same name; for a file, the same size (a folder's size in a browser means
// nothing); with fuzzy, the modified time within 2 s too (Spotlight may name an older copy), for a folder as well: a
// folder found by name alone could be another "src" or "Plans" (story #277 plan review).
function looksLike(p, f, fuzzy, stat = statOf) {
  if (path.basename(p) !== f.name) return false;
  const st = stat(p);
  if (!st) return false;
  if (!st.isDirectory() && f.size != null && st.size !== f.size) return false;
  if (fuzzy && st.isDirectory() && f.modified == null) return false; // a folder by name alone: never from Spotlight
  if (fuzzy && f.modified != null && Math.abs(st.mtimeMs - f.modified) > 2000) return false;
  return true;
}
// Each file's path from Finder's selection (absolute paths), or null.
export function fromSelection(sel, files, stat = statOf) {
  return files.map(f => { const hits = sel.filter(p => looksLike(p, f, false, stat)); return hits.length === 1 ? hits[0] : null; });
}
// One file's path from Spotlight's answers, when exactly one looks like it.
export function fromSpotlight(cands, f, stat = statOf) {
  const hits = [...new Set(cands)].filter(p => p.startsWith("/") && looksLike(p, f, true, stat));
  return hits.length === 1 ? hits[0] : null;
}

const FINDER_SCRIPT = 'tell application "Finder"\nset out to ""\nrepeat with i in (get selection as alias list)\nset out to out & POSIX path of i & linefeed\nend repeat\nreturn out\nend tell';
const run = (cmd, args, ms, env) => new Promise(resolve => {
  execFile(cmd, args, {env, timeout: ms, maxBuffer: 1024 * 1024, encoding: "utf8"}, (err, out, errOut) => resolve(err ? {error: String(errOut || err.message || err).trim().slice(0, 300)} : {out: String(out)}));
});
// The commands (tests name fakes: BRIDGE_FINDER_CMD / BRIDGE_MDFIND_CMD, each a node script or a program).
function cmdOf(env, key, dflt) {
  const c = env[key] || dflt;
  return /\.m?js$/.test(c) ? [process.execPath, [c]] : [c, []];
}
// Finder's selection then Spotlight. → {paths: [path|null], folders: [bool], source: "finder"|"spotlight"|"both"|"", finderError?}
export async function dropPaths(files, {env = process.env, ms = 10000} = {}) {
  const paths = files.map(() => null), used = new Set();
  const [fc, fa] = cmdOf(env, "BRIDGE_FINDER_CMD", "/usr/bin/osascript");
  const sel = await run(fc, fa.length ? fa : ["-e", FINDER_SCRIPT], ms, env);
  let finderError = "";
  if (sel.error) finderError = sel.error;
  else fromSelection(sel.out.split("\n").map(l => l.trim()).filter(Boolean).map(p => p.length > 1 ? p.replace(/\/$/, "") : p), files).forEach((p, i) => { if (p) { paths[i] = p; used.add("finder"); } });
  const [mc, ma] = cmdOf(env, "BRIDGE_MDFIND_CMD", "/usr/bin/mdfind");
  for (let i = 0; i < files.length; i++) {
    if (paths[i]) continue;
    const r = await run(mc, [...ma, "-name", files[i].name], ms, env);
    if (r.error) continue;
    const p = fromSpotlight(r.out.split("\n").map(l => l.trim()).filter(Boolean).slice(0, 500), files[i]);
    if (p) { paths[i] = p; used.add("spotlight"); }
  }
  const folders = paths.map(p => !!(p && statOf(p)?.isDirectory()));
  return {paths, folders, source: used.size === 2 ? "both" : [...used][0] || "", ...(finderError ? {finderError} : {})};
}
