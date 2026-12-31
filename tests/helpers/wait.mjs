// tests/helpers/wait.mjs — wait on what a test is about, not on the clock (to-do #702). This Mac often runs at a load
// average of 50-450 on 16 cores: a fixed sleep "long enough" for a child to start, a timer to fire or a signal to land
// is then too short now and then, and the test fails with nothing wrong.
//   waitFor(f, ms)   polls f (sync or async) every 25 ms until it answers something truthy, and returns that; after ms
//                    (a generous cap, reached only when the thing never happens) it returns f's last answer, so the
//                    assert after it fails with the test's own message.
//   until(what, f, child)  as waitFor, with no time limit at all: for an event of a process the test started (to-do #3984:
//                    a bridge pass needs longer than any limit on a slow runner). It fails when the child is gone, so it
//                    can never happen; a wait that goes on says every 30 s what it waits for (what: words, or a function).
//   passedSince(e, asked)  a watcher's entry once a pass that started at or after `asked` is over, else null (a pass that
//                    was already running when the test asked read the world as it was before).
//   loadFactor()     how many runnable processes there are per core right now, 1 (idle) to 20.
//   scaled(ms)       ms times loadFactor(): for a deadline that is itself what the test checks (a timeout the product
//                    must hit) and so cannot be replaced by an event. On an idle machine it is ms.
import os from "node:os";

export async function waitFor(f, ms = 60000) {
  const end = Date.now() + ms;
  for (;;) { const v = await f(); if (v || Date.now() > end) return v; await new Promise(r => setTimeout(r, 25)); }
}
export const gone = child => child.exitCode !== null || child.signalCode !== null;
export async function until(what, fn, child = null) {
  const name = () => typeof what === "function" ? what() : what;
  for (let said = Date.now(); ;) {
    const dead = !!child && gone(child), v = await fn(); // asked before fn, so what it wrote just before it went still counts
    if (v) return v;
    if (dead) throw new Error("the process exited, so this never happens: " + name());
    if (Date.now() - said >= 30000) { said = Date.now(); console.error("still waiting for " + name().split("\n")[0]); }
    await new Promise(r => setTimeout(r, 100));
  }
}
export const passedSince = (entry, asked) => entry && !entry.pid && entry.startedAt >= asked ? entry : null;
export const loadFactor = () => Math.min(20, Math.max(1, Math.ceil(os.loadavg()[0] / Math.max(1, os.cpus().length))));
export const scaled = ms => ms * loadFactor();
