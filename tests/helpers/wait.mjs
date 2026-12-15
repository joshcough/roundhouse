// tests/helpers/wait.mjs — wait on what a test is about, not on the clock (to-do #702). This Mac often runs at a load
// average of 50-450 on 16 cores: a fixed sleep "long enough" for a child to start, a timer to fire or a signal to land
// is then too short now and then, and the test fails with nothing wrong.
//   waitFor(f, ms)   polls f (sync or async) every 25 ms until it answers something truthy, and returns that; after ms
//                    (a generous cap, reached only when the thing never happens) it returns f's last answer, so the
//                    assert after it fails with the test's own message.
//   loadFactor()     how many runnable processes there are per core right now, 1 (idle) to 20.
//   scaled(ms)       ms times loadFactor(): for a deadline that is itself what the test checks (a timeout the product
//                    must hit) and so cannot be replaced by an event. On an idle machine it is ms.
import os from "node:os";

export async function waitFor(f, ms = 60000) {
  const end = Date.now() + ms;
  for (;;) { const v = await f(); if (v || Date.now() > end) return v; await new Promise(r => setTimeout(r, 25)); }
}
export const loadFactor = () => Math.min(20, Math.max(1, Math.ceil(os.loadavg()[0] / Math.max(1, os.cpus().length))));
export const scaled = ms => ms * loadFactor();
