// tests/helpers/watcher.mjs — run tools/term-watch.sh from a test, and wait on what it does rather than on the clock.
// Each watcher starts in its own process group, so a kill takes its curl, python3 and sleep children with it (a SIGKILL
// to zsh alone leaves them running, holding connections to the test's fake bridge); every watcher still alive when the
// test process exits is killed with its group. waitFor polls a condition up to a generous cap: under CI load (4 files at once on a
// 2-core runner) zsh can take seconds to reach its first poll, so a fixed sleep of 1-3 s failed now and then.
import {spawn} from "node:child_process";

export const SCRIPT = new URL("../../tools/term-watch.sh", import.meta.url).pathname;
const live = new Set();

export function spawnWatcher(args, opts = {}) {
  const c = spawn("zsh", [SCRIPT, ...args], {...opts, detached: true});
  live.add(c); c.once("exit", () => live.delete(c));
  return c;
}
export function killWatcher(c) {
  try { process.kill(-c.pid, "SIGKILL"); } catch { /* the group is gone */ }
  try { c.kill("SIGKILL"); } catch { /* gone */ }
}
export const exited = c => c.exitCode !== null || c.signalCode !== null ? Promise.resolve() : new Promise(r => c.once("exit", r));
export async function waitFor(f, ms = 20000) {
  const end = Date.now() + ms;
  for (;;) { const v = await f(); if (v || Date.now() > end) return v; await new Promise(r => setTimeout(r, 50)); }
}
process.on("exit", () => { for (const c of live) killWatcher(c); });
