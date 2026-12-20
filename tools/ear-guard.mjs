// tools/ear-guard.mjs — the ear guard's rules (story #362, docs/plans/2026-12-20-watcher-restart.md). Pure: no file,
// clock or network here; tools/bridge-hook.mjs --ear-guard runs the loop and keeps the state in <state>/ear-guard.json.
//
// The guard is a background Claude Code hook (Stop and StopFailure, `async` + `asyncRewake`): it sits quietly while the
// registered session's watcher (tools/term-watch.sh) runs, and when the watcher has been dead DEAD_MS while the session
// is idle, it exits 2, which wakes the session with the restart instruction (checked on Claude Code 2.1.353: a guard
// started by one turn's Stop or StopFailure still wakes the idle session after later turns, and a woken turn that fails
// on the API fires StopFailure, which starts the next guard). Nothing is paid while the ear is fine: no wake, no output.
//
// State {session, pending, check, at, tries, fails, wakes, day, dayWakes, gaveUp}:
//   pending: a wake was sent and its turn has not ended yet. The next guard's start settles it: started by StopFailure,
//     the woken turn could not reach the model (a VPN drop: a fail); started by Stop, the turn ran, and `check` asks the
//     guard's first look: watcher alive = it worked (nothing counted), still dead = a try (see look). Tries count toward
//     giving up (the session ran and still did not restart it); fails never do, they only back off.
//   Every wake waits BACKOFF_MS * 2^(tries + fails - 1) after the last one, at most BACKOFF_CAP_MS. Past DAY_MAX wakes a
//   day it waits for the next day (never gives up on it). A watcher alive for RESET_MS clears it all.
export const EAR_GUARD = {
  deadMs: 2 * 60000,        // AC1: dead this long before a wake
  idleMs: 10 * 60000,       // no hook at all for this long also counts as idle (a turn that died with no Stop/StopFailure)
  tries: 3,                 // woken turns that ran without restarting it, then give up (the board says so)
  backoffMs: 2 * 60000,     // 2, 4, 8, 16, 30, 30 ... min between wakes
  backoffCapMs: 30 * 60000,
  resetMs: 5 * 60000,       // a watcher alive this long clears the count
  dayMax: 20,
  lifeMs: 23.5 * 3600000,   // the hook's timeout is 24 h
};

export const freshState = session => ({session, pending: false, check: false, at: 0, tries: 0, fails: 0, wakes: 0, day: "", dayWakes: 0, gaveUp: false});
export const stateFor = (raw, session) => raw && typeof raw === "object" && raw.session === session ? {...freshState(session), ...raw} : freshState(session);

// A guard just started on `event` (Stop or StopFailure): settle a pending wake.
export function settle(st, event) {
  if (!st.pending) return st;
  return {...st, pending: false, ...(event === "StopFailure" ? {fails: st.fails + 1} : {check: true})};
}
// The guard's look at the ear after a Stop-settled wake: alive, the woken turn restarted it (no try); dead, it did not.
export function look(st, alive) {
  if (!st.check) return st;
  return {...st, check: false, ...(alive ? {} : {tries: st.tries + 1})};
}

// Is the main thread idle? Its last hook (the bridge's GET /v1/ai-session `hook`) is a turn's end, or nothing for idleMs.
// deliveredAt: when the ear last handed rows over (they start a turn, which may show no hook before its first tool call):
// newer than that hook and recent = busy.
export function idleOf(hook, now, cfg = EAR_GUARD, deliveredAt = 0) {
  const hookAt = hook && +hook.at > 0 ? +hook.at : 0;
  if (deliveredAt > hookAt && now - deliveredAt < cfg.idleMs) return false;
  if (!hookAt) return true;
  return hook.event === "Stop" || hook.event === "StopFailure" || now - hookAt >= cfg.idleMs;
}

export const backoffOf = (st, cfg = EAR_GUARD) => { const k = st.tries + st.fails; return k <= 0 ? 0 : Math.min(cfg.backoffCapMs, cfg.backoffMs * 2 ** (k - 1)); };
const dayOf = now => { const d = new Date(now); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };

// What to do now: "wait", "wake" or "giveup". deadSince: when the ear went down (ms); idle: idleOf(...).
export function decide({st, now, deadSince, idle, cfg = EAR_GUARD}) {
  if (st.gaveUp) return "wait";
  if (!(deadSince > 0) || now - deadSince < cfg.deadMs || !idle) return "wait";
  if (st.tries >= cfg.tries) return "giveup";
  if (st.day === dayOf(now) && st.dayWakes >= cfg.dayMax) return "wait"; // the day's cap: wait for tomorrow
  if (st.at && now - st.at < backoffOf(st, cfg)) return "wait";
  return "wake";
}

// The state after a wake sent at `now`.
export function woke(st, now) {
  const day = dayOf(now);
  return {...st, pending: true, at: now, wakes: st.wakes + 1, day, dayWakes: st.day === day ? st.dayWakes + 1 : 1};
}

// The words the woken session reads (the hook's stderr, shown as a system reminder). EAR_GUARD_MARK lets the reply guard
// (tools/reply-guard.mjs) treat a turn that only restarts the watcher as silent, like WATCH RENEW.
export const EAR_GUARD_MARK = "EAR GUARD WAKE";
export function wakeText({deadFor, attempt, max, restart}) {
  const mins = Math.max(1, Math.round(deadFor / 60000));
  return `${EAR_GUARD_MARK} (try ${attempt} of ${max}): your watcher has not run for ${mins} min, so the user's messages are not reaching you. ${restart} ` +
    "If a message is still owed, answer it; otherwise end the turn with no text (send nothing to chat).";
}
