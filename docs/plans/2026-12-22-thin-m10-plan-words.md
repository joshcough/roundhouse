# Thin bridge M10: the plan pace words move to the board (to-dos #2045, #2031)

Audit: docs/plans/2026-12-21-bridge-audit.md, row M10. Same method as M2, M4, M5 and M9: the pure word functions go to a
shared file (views/plan-usage.mjs); the board runs them by FFI; the bridge calls the same file for what it still serves.
Built on #459 (thin-m9, open), which has #458 and main in it.

## The audit's claims, checked

| Claim | Checked | What happens |
|---|---|---|
| `usageView` words | Already done (#409): `usageView` serves facts only (`key`, `used`, `left`, `resetsAt`, `at`, `from`, dollars, `period`) | unchanged |
| `windowLabel`, `shortLine` | Already done (#409, #439): they live in views/plan-usage.mjs; the board, the status line tool, pace.mjs and the watcher use them | unchanged |
| The usage popover, the Week / Month / 5h chips | Overstated. Their words are made by the board (PlanPopover.purs, PlanUsage.purs `chip`); nothing worded is served for them | unchanged |
| (not in the audit) the Plan pace sentence and its facts | True. bridge/pace.mjs `pacePlan` composes `line` ("On an even pace: about 50% used, ... Limit now: 3 workers at once.") and `facts[]`, served on GET /v1/tokens and shown as is in Settings > Tokens > Plan pace | MOVE: `paceWords(pace)` in views/plan-usage.mjs makes both from the plan's numbers. The board makes them itself (Tokens.js by FFI); the served `line`/`facts` stay, made by the same function |
| The Plan usage watcher's note ("This week 41%, 5-hour 12%") | Overstated. It is the run's stored note (watcher history), written once when the run ends, already with views/plan-usage.mjs labels; there is nothing served to re-word | STAYS |
| Reading, merging, pacing math | True | STAYS |

## New served facts (on `pace`, GET /v1/tokens)

- `at`: the bridge's clock when the pace was worked out. The board words "resets in", "entered … ago" from it, so the
  words are the same as the served ones, byte for byte (the status and limit are also of that moment).
- `window`: `{key, period, left, resetsAt}` of the window that set the limit (`by`): the 5-hour window or a spend limit.
- Already served and now also read by the board: `usedNow`, `evenNow`, `since`, `reading`, `by`, `limit`, `base`.

## Who reads which fields (all kept)

- `pace.line`, `pace.facts`: an older board (an app build's bundled board). GET /v1/tokens answers the board only (403
  otherwise): no CLI, Swift panel, termboard or watcher reads it.
- `pace.limit`, `base`, `on`, `status`, `source`, `set`, `resetField`, `reading.used`: the board (the switch, the form).
- `plan` on GET /v1/status and /v1/tokens (usageView): the board (chips, popover, Settings > Tokens).
- `quota` on GET /v1/status (quotaCompat): the Swift panels (BridgeStatus.swift, Provider.swift): numbers only.
- tools/statusline-usage.mjs: `shortLine(usageView(...))`, unchanged. tools/watch-plan.mjs: its note, unchanged.
- The queue line ("SLOTS FREE: 1 of 2 (plan pace)"): `pacedLimit`, unchanged.

## B: the board's stamp hashes views/ (#2031)

board/tools/stamp.mjs `sourceFiles` also walks `../views` (every views/*.mjs is bundled into board.js by the FFI files),
so an edit to a views file alone marks bridge/board stale. Test: tests/board-build.test.mjs, a temporary board root whose
hash changes when only its views file changes.

## Edges

- An older bridge (no `at` on pace), or a newer one's status this board does not know: the board shows the served
  `line` and `facts`, as before.
- The words now round the served one-decimal figures (`usedNow`, `evenNow`), as the board must. A figure that falls
  just under a half (45.46, served as 45.5) now reads "about 46%" where it read 45: 96 of 161,280 cases in the one-off
  check, all of them this; every other line and fact is the same, byte for byte. It can touch a typed reading's used
  figure (plus tokens since) and the even pace (a moment in the week); Claude Code's used figure has one decimal already.

## Proof

- tests/pace.test.mjs: the board's words (`paceWords` of the JSON the bridge serves) equal the served `line`/`facts` in
  every status. A one-off check (not committed) against the old pace.mjs over a grid of 161,280 readings: the same
  but for the rounding edge above; the board's words equal the served ones in all of them.
- Board spec (TokensSpec: words from the facts; an older bridge's served line).
- Before/after headless Chromium text and pictures of the plan chip, the popover and Settings > Tokens at 1280 and 390
  px, with made-up weekly and monthly usage.
