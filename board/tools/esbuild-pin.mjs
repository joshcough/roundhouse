// board/tools/esbuild-pin.mjs: the board build must bundle with the esbuild pinned in package.json, or the committed
// board.js changes bytes with whoever built it. `npm run build` runs this first (esbuild is found on PATH, and npm puts
// node_modules/.bin first, so this checks the binary spago will use).
import fs from "node:fs";
import path from "node:path";
import {execFileSync} from "node:child_process";
import {fileURLToPath} from "node:url";

const BOARD = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const pinnedEsbuild = (pkg = JSON.parse(fs.readFileSync(path.join(BOARD, "package.json"), "utf8"))) => pkg.devDependencies.esbuild;
// null when ok, else the message to print
export const esbuildProblem = (pinned, found) => found === pinned ? null
  : `board build refused: esbuild ${found || "(not found)"} is on PATH, package.json pins ${pinned}. Run: cd board && npm ci`;
export function foundEsbuild() {
  try { return execFileSync("esbuild", ["--version"], {encoding: "utf8"}).trim(); } catch { return ""; }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const problem = esbuildProblem(pinnedEsbuild(), foundEsbuild());
  if (problem) { console.error(problem); process.exit(1); }
}
