// bridge/lockwaits.mjs — who waits on which lock, and who holds it (to-do #832: two jobs queued on the machine's test
// slot printed nothing for 20 minutes and the board called them Stuck). Read-only facts for the Work reconcile
// (bridge/server.mjs workReconcile → bridge/agents.mjs agentsReconcile): a job whose processes wait on a lock shows
// "Waiting for test slot · held by <label> · 20m" under Working, never Stuck. Two sources, neither needs a repo to change:
//   - wait records (tools/file-lock.mjs): every taker of a Roundhouse lock (the suite locks, the live lock) writes
//     <lockWaitsDir()>/<pid>.json = {pid, name, lock, since, holder: {pid, at, what}} while it waits. A job waits when one
//     of its processes has a record. Any other tool may write the same record.
//   - the machine's test slot: a folder made with mkdir (atomic), holding `pid` (the holder's) and `repo` (a word for
//     what it tests): ~/.roundhouse-bridge/test.lock, or that folder under its earlier name (tools/legacy.mjs). The app
//     repos' test scripts take it. The waiters write nothing, so they are found by what they run: a process of the job
//     that runs the same script as the slot's holder (its `ps` command), is not the holder, in a job that is not at work
//     and does not hold the slot itself.
// BRIDGE_LOCK_WAITS_DIR and BRIDGE_TEST_SLOT (colon-separated folders) are for tests.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {lockWaitsDir, alive} from "../tools/file-lock.mjs";
import {legacyOf} from "../tools/legacy.mjs";

export const TEST_SLOT = "test slot";
export const LOCK_WAIT_MAX_MS = 6 * 60 * 60 * 1000; // a record older than this is not believed (a pid used again)
const word = (s, n) => String(s == null ? "" : s).split("\n")[0].replace(/\/\S*\//g, "").replace(/[^\w .()#:-]/g, "").trim().slice(0, n); // one line, no paths (a path keeps its last part), no quotes
const pidOf = v => { const n = +String(v == null ? "" : v).trim(); return Number.isInteger(n) && n > 1 && n < 1e8 ? n : 0; };
const timeOf = v => { const t = typeof v === "number" ? v : Date.parse(String(v || "")); return t > 0 ? t : 0; };

export function testSlotDirs(home = os.homedir()) {
  if (process.env.BRIDGE_TEST_SLOT != null) return process.env.BRIDGE_TEST_SLOT.split(":").filter(Boolean);
  const p = path.join(home, ".roundhouse-bridge", "test.lock"), dir = legacyOf(path.dirname(p));
  return [p, ...(dir ? [path.join(dir, "test.lock")] : [])];
}
// The slot's live holder, or null (free, being taken, or its holder is dead): {name, pid, what, since}.
export function readSlot(dir, {isAlive = alive} = {}) {
  try {
    const f = path.join(dir, "pid"), pid = pidOf(fs.readFileSync(f, "utf8").slice(0, 20));
    if (!pid || !isAlive(pid)) return null;
    let what = ""; try { what = word(fs.readFileSync(path.join(dir, "repo"), "utf8").slice(0, 200), 60); } catch { /* none */ }
    return {name: TEST_SLOT, pid, what: what ? what + " tests" : "", since: Math.round(fs.statSync(f).mtimeMs)};
  } catch { return null; }
}
// The live wait records: [{pid, name, since, holder: {pid, what, since}}]. A record whose waiter is dead is removed; one
// whose holder is dead, or that does not parse, is left out.
export function readWaits(dir = process.env.BRIDGE_LOCK_WAITS_DIR || lockWaitsDir(), {isAlive = alive, now = Date.now()} = {}) {
  let names = []; try { names = fs.readdirSync(dir).filter(n => /^\d{1,8}\.json$/.test(n)).slice(0, 200); } catch { return []; }
  const out = [];
  for (const n of names) {
    const f = path.join(dir, n), pid = pidOf(n.slice(0, -5));
    if (!pid || !isAlive(pid)) { try { fs.rmSync(f, {force: true}); } catch { /* not ours to remove */ } continue; }
    let j = null; try { if (fs.statSync(f).size < 4096) j = JSON.parse(fs.readFileSync(f, "utf8")); } catch { /* being written */ }
    const h = j && j.holder && typeof j.holder === "object" ? j.holder : null, since = timeOf(j && j.since);
    if (!j || pidOf(j.pid) !== pid || !h || !pidOf(h.pid) || !isAlive(pidOf(h.pid)) || !since || now - since > LOCK_WAIT_MAX_MS) continue;
    out.push({pid, name: word(j.name, 40) || "a lock", since, holder: {pid: pidOf(h.pid), what: word(h.what, 60), since: timeOf(h.at)}});
  }
  return out;
}
// The script a process runs, by its file name: "/bin/bash tools/test.sh one X" → "test.sh", "node /x/suite-lock.mjs whole"
// → "suite-lock.mjs", a script run by its own name → that name. "" for a shell's -c (its child is the one that waits).
const RUNNERS = /^(?:sh|bash|zsh|dash|ksh|node|python\d?(?:\.\d+)?|ruby|perl|env)$/;
export function scriptOf(command) {
  const w = String(command || "").trim().split(/\s+/).filter(Boolean);
  for (let i = 0; i < w.length && i < 8; i++) {
    const b = path.basename(w[i]);
    if (RUNNERS.test(b.replace(/^-/, ""))) continue;   // the runner itself ("-zsh": a login shell)
    if (w[i] === "-c" || w[i] === "-e" || w[i] === "-lc" || w[i] === "-ic") return "";
    if (w[i][0] === "-" || /^\w+=/.test(w[i])) continue; // a flag, or env's NAME=value
    return b;
  }
  return "";
}
// What each job waits on. trees: Map key → Map pid → cpu (agents.mjs procTrees); procs: Map pid → {command?} (psParse);
// waits: readWaits(); slots: [readSlot()] (nulls allowed); busy: key → true | false | null. Answers Map key → {name,
// since (the record's, else 0: the caller counts from when it first saw the wait), holder: {pid, what, since, key}}:
// holder.key is the job whose processes hold the lock ("" when it is nobody's job).
export function lockWaits({trees, procs, waits = [], slots = [], busy = () => null}) {
  const out = new Map();
  const keyOf = pid => { for (const [k, t] of trees) if (t.has(pid)) return k; return ""; };
  for (const [key, tree] of trees) {
    const w = waits.find(x => tree.has(x.pid) && !tree.has(x.holder.pid));
    if (w) { out.set(key, {name: w.name, since: w.since, holder: {...w.holder, key: keyOf(w.holder.pid)}}); continue; }
    if (busy(key) === true) continue;
    for (const s of slots) {
      if (!s || tree.has(s.pid)) continue;
      const script = scriptOf(procs.has(s.pid) ? procs.get(s.pid).command : "");
      if (!script) continue;
      if ([...tree.keys()].some(pid => pid !== s.pid && scriptOf(procs.has(pid) ? procs.get(pid).command : "") === script)) {
        out.set(key, {name: s.name, since: 0, holder: {pid: s.pid, what: s.what, since: s.since, key: keyOf(s.pid)}});
        break;
      }
    }
  }
  return out;
}
