// tests/helpers/temp.mjs: a test's temp folders and the things that write into them, cleaned up in the right order.
// node runs t.after hooks in the order they were added, so a test that added "remove the folder" before "stop the
// bridge" removed the folder while the bridge's 100-150 ms pollers kept writing there: rmSync lost every retry, threw
// ENOTEMPTY, and the kill after it never ran (3 CI flakes, to-do #500, PR #67). Here one after hook per test does both:
// every process and stop function registered with stopFirst() is stopped (and waited for) first, newest first; only then
// are the folders removed. The order the test registered them in does not matter (to-do #506).
//   tempDir(t, prefix)    a fresh folder under the OS temp folder, removed at the end of t
//   removeAfter(t, path)  remove a folder or file made some other way at the end of t (after every stop)
//   stopFirst(t, what)    a ChildProcess (SIGKILL to it and its group, then wait for its exit) or a function (awaited)
//   stopProc(child)       SIGKILL a child (and its group) and resolve once it has exited
// t is a test context, or the test function itself (test.after) for a folder that lives as long as the file.
import {mkdtempSync} from "node:fs";
import {rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";

const killGroup = c => { try { process.kill(-c.pid, "SIGKILL"); } catch { /* gone, or not a group leader */ } try { c.kill("SIGKILL"); } catch { /* gone */ } };

// A bridge from startBridgeProc is unref'd (so a file whose hooks never ran still exits): ref it again while we wait,
// or the test runner sees an idle event loop with this promise pending and cancels the file. A child that never reports
// its exit (it cannot ignore SIGKILL, but its 'exit' may be lost) is given up on after 10 s.
export function stopProc(c) {
  if (!c || c.exitCode !== null || c.signalCode !== null) return Promise.resolve();
  const gone = new Promise(r => { const cap = setTimeout(r, 10000); c.once("exit", () => { clearTimeout(cap); r(); }); });
  c.ref?.();
  killGroup(c);
  return gone;
}

const owned = new WeakMap();
function cleanupOf(t) {
  let c = owned.get(t);
  if (c) return c;
  c = {stops: [], paths: []};
  owned.set(t, c);
  t.after(async () => {
    owned.delete(t);
    let first = null;
    for (const stop of c.stops.splice(0).reverse()) { try { await stop(); } catch (err) { first ??= err; } }
    for (const p of c.paths.splice(0)) { try { await rm(p, {recursive: true, force: true, maxRetries: 5, retryDelay: 50}); } catch (err) { first ??= err; } }
    if (first) throw first;
  });
  return c;
}

export function tempDir(t, prefix = "rh-test-") {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  cleanupOf(t).paths.push(dir);
  return dir;
}

export function removeAfter(t, p) { cleanupOf(t).paths.push(p); return p; }

export function stopFirst(t, what) {
  const stop = typeof what === "function" ? what : () => stopProc(what);
  cleanupOf(t).stops.push(stop);
  return what;
}
