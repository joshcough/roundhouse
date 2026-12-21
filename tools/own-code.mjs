// tools/own-code.mjs: has the code this long-running loop loaded changed on disk (to-do #2106)? A node process keeps the
// code it started with: live-merge ran for a week without the fixes its checkout had. ownCode(entry) hashes the entry file
// and every file it imports by a relative path (and theirs) at the start; changed() is asked between two passes.
import fs from "node:fs";
import path from "node:path";
import {createHash} from "node:crypto";

export const SETTLE_MS = 2000; // the files must stay the same this long: a git checkout in the middle is not the new code
const IMPORTS = /(?:\bfrom|\bimport)\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g;

function importsOf(entry) {
  const seen = new Set(), todo = [path.resolve(entry)];
  while (todo.length) {
    const f = todo.pop();
    if (seen.has(f)) continue;
    let text; try { text = fs.readFileSync(f, "utf8"); } catch { continue; } // a path in a comment, not a file
    seen.add(f);
    for (const m of text.matchAll(IMPORTS)) todo.push(path.resolve(path.dirname(f), m[1]));
  }
  return [...seen];
}
const hashOf = f => { try { return createHash("sha256").update(fs.readFileSync(f)).digest("hex"); } catch { return null; } };

// {files, changed()}: changed() answers the files whose content is new and settled, else []. A file that is missing or
// still changing means an update is under way: [] now, looked at again after the next pass.
export function ownCode(entry, {sleep = ms => new Promise(r => setTimeout(r, ms))} = {}) {
  const files = importsOf(entry);
  const read = () => files.map(hashOf);
  const start = read();
  return {files, async changed() {
    const a = read();
    if (a.includes(null) || a.every((h, i) => h === start[i])) return [];
    await sleep(SETTLE_MS);
    const b = read();
    return b.every((h, i) => h === a[i]) ? files.filter((f, i) => b[i] !== start[i]) : [];
  }};
}
