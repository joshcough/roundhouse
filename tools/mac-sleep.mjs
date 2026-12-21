// tools/mac-sleep.mjs: did the Mac go to sleep during a test run (to-do #2153)? A closed lid stops the clock under tests
// that wait, and they fail with nothing wrong in the change. Read from `pmset -g log`, whose lines look like
//   2026-12-22 04:43:00 +0800 Sleep               <tab>Entering Sleep state due to 'Clamshell Sleep':...
import {spawnSync} from "node:child_process";

const SLEEP = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) ([+-]\d\d)(\d\d)\s+Sleep\s+Entering Sleep state\b/gm;

// The first sleep in the log text from `from` to `to` (Dates), or null. The log has whole seconds.
export function sleepIn(text, from, to) {
  const start = Math.floor(from.getTime() / 1000) * 1000;
  for (const m of String(text).matchAll(SLEEP)) {
    const at = new Date(`${m[1]}T${m[2]}${m[3]}:${m[4]}`);
    if (at.getTime() >= start && at <= to) return at;
  }
  return null;
}
// The same from this Mac's log; null when it cannot be read (no pmset, an error, too slow).
export function sleptBetween(from, to) {
  const r = spawnSync("pmset", ["-g", "log"], {encoding: "utf8", maxBuffer: 256 * 1024 * 1024, timeout: 60000});
  return r.status === 0 ? sleepIn(r.stdout, from, to) : null;
}
