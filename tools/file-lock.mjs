// tools/file-lock.mjs — the lock behind the live lock (tools/live.mjs, to-do #542) and the suite locks
// (tools/suite-lock.mjs, to-do #562). No imports beyond node, so tools/test-clean-home.sh can use it in any checkout.
// A lock is a file holding {pid, at, what}, made with link() (atomic: one taker wins). A lock whose pid is dead is stale and
// taken over. A second taker waits, polling every 250 ms, up to waitMs, then throws (never skips).
// While it waits it says so in a wait record (to-do #832: jobs queued on a lock printed nothing and read as stuck):
// <lockWaitsDir()>/<pid>.json = {pid, name, lock, since, holder: {pid, at, what}}, removed when the wait ends. One folder
// for the whole machine, so a bridge finds every waiter without knowing where each lock lives (bridge/lockwaits.mjs
// reads it; a record whose pid is dead is ignored). Writing it never fails a run.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const sleepMs = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
export const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };
export const readLock = f => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } };
export const lockWaitsDir = (home = os.homedir()) => process.env.RH_LOCK_WAITS_DIR || path.join(home, ".roundhouse-locks", "waits");
function waitRecord(f, name, since, cur) {
  const file = path.join(lockWaitsDir(), process.pid + ".json");
  try {
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.writeFileSync(file + ".new", JSON.stringify({pid: process.pid, name, lock: f, since, holder: {pid: cur.pid, at: cur.at, what: cur.what}}) + "\n");
    fs.renameSync(file + ".new", file);
    return file;
  } catch { return ""; }
}
function takeLock(f, what) {
  const tmp = `${f}.${process.pid}.new`;
  fs.writeFileSync(tmp, JSON.stringify({pid: process.pid, at: new Date().toISOString(), what}) + "\n");
  try { fs.linkSync(tmp, f); return true; } catch (e) { if (e.code === "EEXIST") return false; throw e; } finally { fs.rmSync(tmp, {force: true}); }
}
// A lock whose holder is dead: moved aside (atomic), and removed only if the one moved is still that dead holder's.
function clearStale(f) {
  const cur = readLock(f);
  if (!cur || !Number.isInteger(cur.pid) || alive(cur.pid)) return false;
  const aside = `${f}.${process.pid}.stale`;
  try { fs.renameSync(f, aside); } catch { return false; }
  const moved = readLock(aside);
  if (moved && moved.pid === cur.pid && moved.at === cur.at) { fs.rmSync(aside, {force: true}); return true; }
  try { fs.linkSync(aside, f); } catch { /* someone took the lock meanwhile; theirs stands */ }
  fs.rmSync(aside, {force: true});
  return false;
}
// Take lock file f for this process (waiting as above); returns release(). name, waiting(cur) and timedOut(cur) word the
// messages: cur is the holder's {pid, at, what}, or null while it is being written. slot: what the wait record calls the
// lock ("test slot": the board's "Waiting for test slot"), else name.
export function acquireLock(f, what, {waitMs, log = () => {}, name = "lock", slot = "", waiting = cur => `waiting for pid ${cur ? cur.pid : "?"}`, timedOut = cur => `pid ${cur ? cur.pid : "?"} still holds ${f} after ${Math.round(waitMs / 1000)} s`} = {}) {
  fs.mkdirSync(path.dirname(f), {recursive: true});
  const until = Date.now() + waitMs;
  const since = new Date().toISOString();
  let told = false, rec = "", recPid = 0;
  try {
    while (!takeLock(f, what)) {
      if (clearStale(f)) { log(`took over a stale ${name} (its holder had died)`); continue; }
      const cur = readLock(f);
      // said before the deadline is looked at: a run that gives up has always named who it waited for, even when its
      // first look at the lock came after the deadline (a short wait on a loaded machine, to-do #702)
      if (!told && cur) { log(waiting(cur)); told = true; }
      if (cur && cur.pid !== recPid) { rec = waitRecord(f, slot || name, since, cur) || rec; recPid = cur.pid; } // again when the holder changes
      if (Date.now() >= until) throw new Error(timedOut(cur));
      sleepMs(250);
    }
  } finally { if (rec) fs.rmSync(rec, {force: true}); }
  return () => { const cur = readLock(f); if (cur && cur.pid === process.pid) fs.rmSync(f, {force: true}); };
}
