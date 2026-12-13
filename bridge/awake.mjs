// bridge/awake.mjs (#2006, plan 2026-12-09 O2): keeps the Mac awake while work is running or waiting on the user.
// The bridge counts its reasons (Agents rows running or waiting, open cards) and calls update(count); while the count
// is above zero, and for LINGER_MS after it drops to zero, one child `/usr/bin/caffeinate -i -s -w <bridge pid>` holds
// a "prevent idle sleep" (and, on power, "prevent system sleep") assertion. Spawned from an argv list, never a shell.
// -w makes caffeinate exit when the bridge does, so a crash or kill -9 leaves no orphan; stop() kills it at a normal
// exit too. It cannot keep a closed laptop on battery awake (macOS sleeps it anyway).
// createAwake({on, pid, spawn, now, linger, bin, log}): spawn and now are injectable for tests.
import {spawn as nodeSpawn} from "node:child_process";

export const AWAKE_LINGER_MS = 10 * 60 * 1000;
export const AWAKE_RESPAWN_MS = 60 * 1000; // a child that died early is replaced at most once a minute (no spawn loop)
export const CAFFEINATE = "/usr/bin/caffeinate";

// awakeRowCounts(row, now): does this Agents row keep the Mac awake? Running or waiting, not gone quiet, and with a
// sign of life in the last AWAKE_ROW_STALE_MS. The bridge marks only automatic rows quiet (30 min); a hand-made row
// nobody marks done would otherwise hold the Mac awake for good (code review of #2006).
export const AWAKE_ROW_STALE_MS = 6 * 60 * 60 * 1000;
export function awakeRowCounts(a, now = Date.now()) {
  if (!a || (a.state !== "running" && a.state !== "waiting") || a.quietAt) return false;
  const last = Math.max(+a.lastAt || 0, +a.statusAt || 0, +a.stateAt || 0, +a.startedAt || 0);
  return now - last < AWAKE_ROW_STALE_MS;
}

// awakeSetting(raw): "on" | "off" for a flag/env/profile value, or null when it is not one we know (the caller falls
// through to its default). A value we do not understand never turns it on.
export function awakeSetting(raw) {
  if (raw == null || raw === "") return null;
  const v = String(raw).trim().toLowerCase();
  if (["on", "yes", "1", "true"].includes(v)) return "on";
  if (["off", "no", "0", "false", "none"].includes(v)) return "off";
  return "bad";
}

export function createAwake({on = true, pid = process.pid, spawn = nodeSpawn, now = Date.now, linger = AWAKE_LINGER_MS, bin = CAFFEINATE, log = () => {}} = {}) {
  let child = null, since = null, reasons = 0, endedAt = 0, busy = false, lastSpawnAt = -Infinity, stopped = false;
  function start() {
    if (child || stopped) return;
    const t = now();
    if (t - lastSpawnAt < AWAKE_RESPAWN_MS) return;
    lastSpawnAt = t;
    let c;
    try { c = spawn(bin, ["-i", "-s", "-w", String(pid)], {stdio: "ignore"}); } catch (err) { log("awake: could not start caffeinate: " + err.message); return; }
    child = c;
    if (since == null) since = t;
    c.on("error", err => { log("awake: caffeinate: " + err.message); if (child === c) child = null; });
    c.on("exit", () => { if (child === c) { child = null; if (!stopped) log("awake: caffeinate ended early; it starts again on the next check"); } });
    log("awake: holding (" + reasons + " reason" + (reasons === 1 ? "" : "s") + ")");
  }
  function release(why) {
    since = null;
    if (!child) return;
    const c = child; child = null;
    try { c.kill("SIGTERM"); } catch { /* already gone */ }
    log("awake: released (" + why + ")");
  }
  return {
    // update(n): the bridge's current reason count. Starts, keeps or (after the linger) releases the child.
    update(n) {
      if (!on || stopped) return;
      reasons = Math.max(0, +n || 0);
      const t = now();
      if (reasons > 0) { busy = true; start(); return; }
      if (busy) { busy = false; endedAt = t; } // the first check that saw none: the linger counts from here
      if (since == null && !child) return;
      if (t - endedAt >= linger) release("no work for " + Math.round(linger / 60000) + " min");
      else start(); // still inside the linger: an early-dead child is replaced
    },
    // stop(): at bridge exit. Synchronous (it runs in process "exit").
    stop() { stopped = true; release("bridge exit"); },
    holding: () => !!child,
    child: () => child,
    // what GET /v1/status carries: counts only, never titles
    status: () => ({on: !!child, enabled: !!on, since: child ? since : null, reasons}),
  };
}
