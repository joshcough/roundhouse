# Thin bridge M8: the watcher sheet's words and order move to the board (to-do #1956)

Audit: docs/plans/2026-12-21-bridge-audit.md, row M8. Same method as M7/M10/M6 (PRs #408-#410): the pure view
functions go to `views/watchers.mjs`; the board loads them by FFI (`board/src/Bridge/Types/Watcher.js`); the bridge
serves facts. No UI change.

## What moves

- `watcherAbout` (the card's "what it watches" and "what its next pass looks at" words, with `BEAT_ABOUT`, `plural`,
  `names`): now `views/watchers.mjs watcherAbout(id, settings)`. Its input is the watcher's own settings view
  (`watcherSettingsView(cfg, host)[id]`, already served to both boards on the Settings page, no secrets) instead of the
  raw config, so no host argument is needed (the issues counts there are already only the bridge's host).
- The group order and headings of the watchers list (`watchersViewAll`'s sort, `groupLabel`): `WATCHER_GROUPS`,
  `watcherGroupLabel`, `sortWatchers` in `views/watchers.mjs`. The bridge imports `WATCHER_GROUPS` from there for its
  load check and still serves each watcher's `group` id (the table decides it); the board sorts the list and names the
  heading. A served `groupLabel` / `about` / `next` (an older bridge) still wins over the board's own.

## What the bridge keeps serving

- The list: every watcher with `group` (no `groupLabel`, table order, not sorted).
- The card (GET /v1/watchers/<id>): `watcher`, `settings` (that watcher's settings view; none for an outside job),
  `passes`, `open`, `todos`, `editable`, `limitSec`, `live`. No `about` / `next`.
- STAYS, on purpose:
  - The `open` / `todos` join (`server.mjs watcherCard`). The audit called it a join over data the board has; it is
    not: it reads done to-dos the passes name, each to-do's work link, the agents' `todoIds` (young rows too, which
    are never listed) and the watcher's own rows map in watchers-state.json. None of that is on the board, and serving
    it all would be more bridge, not less.
  - `offHostText`: it is the words of a refusal (404/409 from the card, POST and Run now), like the error codes M5
    keeps; the board never builds it.

## Fixtures

- `tests/contract/served.json` `watchers`: `served` is the list as the route now answers it (table order, no
  `groupLabel`); `expect` stays in sorted group order, so ServedContractSpec proves the board sorts it.
- Tests: `tests/watcher-cards.test.mjs` and `tests/code-host.test.mjs` call `views/watchers.mjs watcherAbout` with
  the settings view; `tests/watcher-groups.test.mjs` checks the table's groups and that `sortWatchers` puts them in
  order; the card route test checks `settings` is served and `about` is not. Board: WatcherCardSpec (about/next made
  from served settings), WatchersSpec (list sorted, heading named).

## Proof

Headless Chromium before/after pictures of the watcher sheet (several watchers) and the Work tab's watcher groups on
a throwaway dev bridge (board/tools/dev.mjs); the suites for the touched files.
