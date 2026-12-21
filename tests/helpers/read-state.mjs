// tests/helpers/read-state.mjs: read a JSON state file a live bridge is writing. The bridge writes in place (truncate, then
// write), so a read can see an empty or half file for as long as the bridge's process is off the CPU, which on a busy CI
// runner is many milliseconds. Between tries this sleeps, so the writer gets the CPU; a file that never parses is an error
// that names it. It never answers "nothing there" for a file that is there: a test then blamed the bridge for a lost row
// (to-do #2094: "Cannot read properties of undefined (reading 'text')").
import {readFileSync} from "node:fs";

export function readState(file, {tries = 1000, pauseMs = 5} = {}) {
  const nap = new Int32Array(new SharedArrayBuffer(4));
  let text = "";
  for (let i = 0; i < tries; i++) {
    try { text = readFileSync(file, "utf8"); } catch (e) { if (e.code === "ENOENT") return null; throw e; }
    try { return JSON.parse(text); } catch { Atomics.wait(nap, 0, 0, pauseMs); }
  }
  throw new Error(`${file} never became whole JSON (${text.length} characters: ${JSON.stringify(text.slice(-80))})`);
}
