// board/tools/stamp.mjs: after `spago bundle` wrote ../bridge/board/board.js, copy the static files next to it and
// write bridge/board/SOURCE: a hash of every source file, so a test can say the committed build matches its source.
// The sources include ../views/*.mjs (to-do #2031): the board's FFI files bundle them, so an edit there alone changes
// board.js and must mark the build stale.
//   node tools/stamp.mjs --write   (the build)   node tools/stamp.mjs --check   (exit 1 when the build is stale)
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {scaleText} from "./text-scale.mjs";

const BOARD = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.resolve(BOARD, "../bridge/board");

// The static files the build copies next to board.js (each one also needs a BOARD_FILES route in bridge/board.mjs).
export const STATIC = ["index.html", "board.css", "icon.png", "apple-touch-icon.png", "notify.js"];

export function sourceFiles(root = BOARD) {
  const out = [];
  const walk = d => { for (const n of fs.readdirSync(d, {withFileTypes: true}).sort((a, b) => a.name < b.name ? -1 : 1)) {
    const p = path.join(d, n.name);
    if (n.isDirectory()) walk(p); else out.push(p);
  } };
  for (const d of ["src", "static"]) walk(path.join(root, d));
  const views = path.join(root, "..", "views"); // the shared views the FFI files import (thin bridge)
  for (const n of fs.readdirSync(views).filter(n => n.endsWith(".mjs")).sort()) out.push(path.join(views, n));
  for (const f of ["spago.yaml", "spago.lock", "package.json", "package-lock.json", "tools/text-scale.mjs"]) out.push(path.join(root, f));
  return out;
}
export function sourceHash(root = BOARD) {
  const h = crypto.createHash("sha256");
  for (const f of sourceFiles(root)) h.update(path.relative(root, f).split(path.sep).join("/") + "\0").update(fs.readFileSync(f)).update("\0");
  return h.digest("hex").slice(0, 16);
}

// #2019: the bundle carries its own stamp (Utils/Build.js holds the marker with 16 underscores; the build writes the hash
// in), so the page knows which build it is and can compare it with the one the bridge serves now (GET /v1/board/thread
// "build"). Exactly one marker, or the build stops: a minifier that folded it away would make the reload bar silent.
export const BUILD_MARK = /nr-board-build:[0-9a-f_]{16}/g;
export function embedBuild(js, hash) {
  const n = (js.match(BUILD_MARK) || []).length;
  if (n !== 1) throw new Error(`board.js has ${n} build markers (nr-board-build:...), not 1: see board/src/Utils/Build.js`);
  return js.replace(BUILD_MARK, "nr-board-build:" + hash);
}
export const embeddedBuild = js => { const m = /nr-board-build:([0-9a-f_]{16})/.exec(js); return m ? m[1] : ""; };

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const hash = sourceHash();
  if (process.argv.includes("--check")) {
    let had = ""; try { had = fs.readFileSync(path.join(OUT, "SOURCE"), "utf8").trim(); } catch {}
    if (had !== hash) { console.error(`bridge/board is stale: SOURCE ${had || "(none)"}, sources ${hash}. Run: cd board && npm run build`); process.exit(1); }
    const inJs = embeddedBuild(fs.readFileSync(path.join(OUT, "board.js"), "utf8"));
    if (inJs !== hash) { console.error(`bridge/board/board.js carries build ${inJs || "(none)"}, sources ${hash}. Run: cd board && npm run build`); process.exit(1); }
    console.log("bridge/board matches its sources (" + hash + ")");
  } else {
    for (const f of STATIC) fs.copyFileSync(path.join(BOARD, "static", f), path.join(OUT, f));
    // to-do #760: the served board.css is the source with every px text size multiplied by --ts (Settings' Text size)
    fs.writeFileSync(path.join(OUT, "board.css"), scaleText(fs.readFileSync(path.join(BOARD, "static", "board.css"), "utf8")));
    const js = path.join(OUT, "board.js");
    fs.writeFileSync(js, embedBuild(fs.readFileSync(js, "utf8"), hash));
    fs.writeFileSync(path.join(OUT, "SOURCE"), hash + "\n");
    console.log("bridge/board built from sources " + hash + "; board.js " + fs.statSync(path.join(OUT, "board.js")).size + " bytes");
  }
}
