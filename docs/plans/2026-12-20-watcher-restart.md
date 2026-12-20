# Watchers restart themselves (story #362)

The user (msg 1763): "Have a way for me to automatically restart watchers that stop (like due to vpn)".

## What stops the ear today

The ear is `tools/term-watch.sh`, run by the registered session as a background Bash. It ends by design when it prints
a row (the row wakes the session, which relaunches it). The Stop guard refuses a turn's end while no watcher runs (at
most 3 times in a row). It stays dead when:

1. the woken turn fails with an API error (a VPN drop cuts the Anthropic API, not the 127.0.0.1 bridge): Claude Code
   fires `StopFailure`, not `Stop`, so no guard runs and nothing wakes the session again;
2. the Stop guard's loop guard lets the turn end (3 refusals, or `stopGuard: remind`);
3. the watcher was killed (TaskStop, a crash) while the session was idle.

In all three the session is idle and nothing wakes it until the user types at the Mac.

## AC1: the ear guard wakes the idle session

Claude Code's `asyncRewake` hook option: a command hook that runs in the background and, when it exits 2, wakes an idle
session with its stderr as a system reminder. Spiked on Claude Code 2.1.353 (a scratch folder, its own settings, tmux):

- `async` + `asyncRewake` together: a Stop entry that exits 2 after 25 s woke the idle session; the wake lands as a
  task-notification user entry ("Stop hook feedback" summary, the text in a system-reminder).
- a guard started by turn 1's Stop still woke the session after turn 2 had run and ended (it outlives turns).
- `timeout: 86400` is accepted.
- a StopFailure entry (an API stub answering 400) with the same keys also woke the session: the woken turn failed
  again and the next StopFailure started the next guard.

So:

- `tools/hook-entries.mjs`: a background entry `bridge-hook.mjs --ear-guard` on Stop and on StopFailure
  (`async: true, asyncRewake: true, timeout: 86400`), and a plain StopFailure entry so the bridge hears that event too
  (heartbeat; `aiStateOf` treats it as a turn's end).
- `bridge-hook.mjs --ear-guard` (tools/ear-guard.mjs holds the rules, pure):
  - checks first that it is the registered AI's (not a worker's, not another session's, stopGuard not off), then takes
    `<state>/ear-guard.lock` (temp file + rename); an older guard is stopped only if `ps` shows it is an `--ear-guard`.
  - every 15 s: GET /v1/ai-session. Quits (exit 0) when another guard took the lock, its Claude Code (ppid, checked in
    the spike: the hook's parent is claude itself) is gone, or another session registered; ends itself at 23.5 h.
  - dead = no parked ear poll, no live watcher lock, `watcher.alive` false; ear.off or a refused start (watch-refused,
    10 min) never counts.
  - wakes when dead 2 min AND idle (the bridge's last main-thread hook is Stop or StopFailure, or no hook for 10 min),
    so a long turn is never interrupted.
  - state `<state>/ear-guard.json`: a pending wake is settled by the next guard's start: StopFailure = a fail (the API
    was not reachable); Stop = the turn ran, and the guard's first look decides (watcher alive: it worked; still dead: a
    try). Wakes back off 2, 4, 8, 16, 30 min (tries + fails); 3 tries give up (said once on the board); fails never give
    up (a long VPN outage costs no tokens: those calls fail). Past 20 wakes a day it waits for the next day. A watcher
    alive 5 min clears it all. Idle also needs no ear delivery newer than the last hook (rows start a turn that may show
    no hook before its first tool call).
  - the wake: POST /v1/ai-session/rewake, stderr "EAR GUARD WAKE (try k of 3): your watcher has not run for n min ...
    <the exact restart> If a message is still owed, answer it; otherwise end the turn with no text", exit 2.
- tools/reply-guard.mjs: a woken turn that only restarts the watcher stays silent, like WATCH RENEW.
- No API reachability check (dropped after review: node fetch ignores HTTPS_PROXY, and a failed wake now starts the
  next guard by itself).

## AC2: a network drop while waiting keeps the classic watcher waiting

The classic form already slept 5 s and polled again when curl got nothing. It now backs off like `--stream` (2 s up to
30 s, silent: output would wake the session for nothing), and an answer that is not the bridge's JSON (a proxy's page
while a VPN reconnects) counts as "down" too (ear-core.mjs --format exits 4) instead of a 1 s spin.

## AC3: the board shows the auto-restart

- bridge: POST /v1/ai-session/rewake (local, registered session only) keeps the last wake; the ear coming back within
  10 min of it becomes `watcher.restarted` (served 15 min). `watcherInfo()` serves `rewake`, `restarted`,
  `restartedNotice`.
- notices (bridge/served.mjs): the "Claude isn't listening" notice gains one sentence ("Roundhouse woke Claude at 9:44
  PM to restart it (try 1 of 3)." or, after giving up, "... did not restart: start it again at the Mac."); after the
  restart, an info notice `watcher-restarted`. The boards draw served notices already: no board code change.

## Install

The new entries reach a Mac when its hook installer runs again (`hook-install.mjs --write`, or install-agent-console).
