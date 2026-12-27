// The library is app-neutral: an app's vocabulary (its modes, its domain
// words) lives in the app's host adapter, never here. Wire names (x-nr-*
// headers) are allowed — they're protocol, kept for compatibility.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const FORBIDDEN = /\b(learning|annotations?|rollnotes|chords?|meters?|night roll)\b/i; // whole words: "parameters" is protocol, not vocabulary
const walk = d => readdirSync(d).flatMap(f => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });

test("library code carries no app vocabulary", () => {
  const hits = [];
  for (const dir of ["web", "bridge", "board/static"]) {
    let files = []; try { files = walk(new URL("../" + dir, import.meta.url).pathname); } catch { continue; }
    for (const f of files.filter(f => /\.(m?js|css)$/.test(f) && !f.includes("/bridge/board/"))) { // built on main only (tools/built-files.mjs), so its stylesheet is read at the source, board/static: a fix there is not red until the rebuild. board.js is compiled PureScript and libraries, the page's own words
      readFileSync(f, "utf8").split("\n").forEach((l, i) => {
        if (FORBIDDEN.test(l.replace(/x-nr-[\w-]+/g, ""))) hits.push(`${f}:${i + 1}: ${l.trim()}`);
      });
    }
  }
  assert.deepEqual(hits, []);
});

// The Swift package is app-neutral too, and holds the rules the native apps promised: no native dialogs, no pasteboard reads.
test("swift library code carries no app vocabulary, native dialogs or pasteboard reads", () => {
  const walkSwift = d => readdirSync(d).filter(f => !f.startsWith(".")).flatMap(f => { const p = join(d, f); return statSync(p).isDirectory() ? walkSwift(p) : [p]; });
  const BANNED = /\.alert\(|\.confirmationDialog\(|UIAlertController|UIPasteboard/;
  const hits = [];
  for (const f of walkSwift(new URL("../swift/Sources", import.meta.url).pathname).filter(f => f.endsWith(".swift"))) {
    readFileSync(f, "utf8").split("\n").forEach((l, i) => {
      // CopyButton.swift alone may name the pasteboard: it only ever writes (Copy); Paste is the system PasteButton.
      if (FORBIDDEN.test(l.replace(/x-nr-[\w-]+/g, "")) || (BANNED.test(l) && !(f.endsWith("CopyButton.swift") && /UIPasteboard/.test(l) && !/\.alert\(|\.confirmationDialog\(|UIAlertController/.test(l)))) hits.push(`${f}:${i + 1}: ${l.trim()}`);
    });
  }
  assert.deepEqual(hits, []);
});

// The generic profile's brief (work-ready plan B3a, done test 7): a second Mac's session hears no home-Mac rule.
test("docs/ai-brief-generic.md names no person, home device, model pipeline or Night Roll path, and stays under 4000 characters", () => {
  const brief = readFileSync(new URL("../docs/ai-brief-generic.md", import.meta.url), "utf8");
  assert.ok(brief.length < 4000, String(brief.length));
  assert.doesNotMatch(brief, /\bJosh\b|iPad|\bFable\b|\bSonnet\b|TestFlight|night roll/i);
});
