# Thin bridge M1: the Work rows' words move to the board (to-dos #2045, #2181)

Audit: docs/plans/2026-12-21-bridge-audit.md, row M1. Same method as M2, M4, M5, M9 and M10: the pure view functions go
to `views/agents.mjs`; the board runs them by FFI (`board/src/Bridge/Types/Agent.js`) over the served row; the bridge
makes its served fields with the same functions for its other clients. No UI change.

## The audit's claim, checked

"`agentShowOwn` line text, tone, bar, `{last}` tokens; `shown()` view fields; `agentRank`/`rankHold`; `agentActions`:
pure wording from row facts." Overstated. Which case a row is in (`agentShowOwn`'s order of checks) reads facts the
bridge never serves and the board cannot hold: the store's `task` (its orphan, lock, busy and output marks, command), the
other rows in the box (`liveChildOf`, `jobWaitOn`: a helper's or job's label), `stopBy`/`hb` (a stop with no report),
`ciAt`, `statusAt` against `stateAt` (a hand step), `ask.expiresAt`, `stall.what`, the Work check's freshness. And the
case is the `group`/`kind`, which push, the badge, awake, Live Activity, the stall lines and `agentRank` read. So the
choice of case stays; its words move.

## What moves (views/agents.mjs)

| Rule | Was | Board | Bridge |
|---|---|---|---|
| The sentence, tone, `step` and bar of every case (30 cases), with `PROMPT_WHY`/`REFUSED_WHY` | `agentShowOwn`'s strings | `agentWords(row.say)` | `agentShowOwn` picks the case and its facts, then the same `agentWords` |
| The taps a row offers (`seen`, `pause`, `resume`, `stop`) | `agentActions`, `agentCanSeen`, `agentStopsJob` | from the served `worker`, `state`, `show.kind`/`group` | the same functions (the routes' refusals use them) |
| A pause/resume/stop request's line | `agentRequest` | `requestLine(action, lapsed)` | the same |

The bridge now serves `say` beside `show`: the case (`w`) and only the facts its words need (names that were already in
the line: what the card or prompt asks, what it waits on, the lock, the step counts). `show` is served as before. The
board takes `tone`, `line`, `step`, `bar`, `actions` and `request.line` from views/agents.mjs whenever a row has `say`;
a row from an older bridge (no `say`) keeps its served words.

## Kept in the bridge, on purpose

- `show.group`, `show.kind`: push, the badge, `counts`, `needsYou`, awake, Live Activity, the STALLED and work-check
  watcher lines, Siri (`ChatIntents` counts `group == "working"`).
- `show.rank` and its hold (`agentRank`, `rankHold`, the store's `rk`): the hold is stored state the sweep moves, and
  a move bumps `rev`.
- The `{last}`-family times that shown() serves (`lastAt` swapped for the stall's, lock's or quiet's since,
  `quietSince`, `finishedAt`, `tickAt`, `timerEnd`): they are facts from the store (the board already fills the tokens).
- `stuckWhat`, `childName`, `jobWaitOn`, `waitKeyOf`: they read the store's task, command and other rows. Their result is
  a fact in `say`.
- `agentsWrongDetail` (the "This is wrong" to-do text) and the chat/inbox notes that use `PROMPT_WHY`/`REFUSED_WHY`:
  bridge-made messages, not row words (they import the tables from views/agents.mjs).

## Who reads the served fields (kept, made by views/agents.mjs)

- `show.line`, `show.tone`, `show.group`: termboard (`bridge/termboard.mjs`).
- `show.*`, `actions`, `request`: the legacy Swift panels (`swift/Sources/BridgeChat/AgentsStore.swift`, `AgentsPanel.swift`)
  and their tests; `show.group`: Siri (`app/App/Sources/ChatIntents.swift`).
- `show.kind`, `show.group`, `actions`, `show.bar`: the contract fixture (`tools/served-contract.mjs` expect rows).
- `show.line`: `agentsWrongDetail` ("Showed:"), the agents tests.
- The CLI prints no agent row words.

## Proof

- `tests/agent-views.test.mjs`: every row of the contract seed and a box of every case: `agentWords(say)` equals the
  served show's words, and the actions and request line made from the served row equal the served ones.
- The board's specs; the agents tests; tests/lint.test.mjs; the contract tests, one file at a time.
- Headless Chromium before/after row texts and pictures of the Work lane (Now and Finished) at 1280 and 390 px (touch)
  with made-up agents in every state (`proof/rows.mjs`, not committed), compared. Two throwaway bridges ran with the
  same seed, one from main and one from this branch, and were shot side by side. The row texts were equal except for
  a timer that ticked a minute between shots. Three of the four pictures were pixel-identical; the fourth (1280 Now)
  differed only in that timer's line and one row of pixels in the top bar.
- An old-against-new check over 33,600 made-up served rows (three seeds, 29 of the 30 cases; the 30th, a worker waiting on its helper with no steps, is in tests/agent-views.test.mjs) found them byte-equal apart from
  the new `say`, and the board's words from `say` were equal to the served ones.
