# Thin bridge M11: the token report's words move to the board (to-do #2030)

Audit: docs/plans/2026-12-21-bridge-audit.md, row M11. Same method as M7/M10/M6/M8 (PRs #408-#410, #427): the words go
to `views/tokens.mjs`; the board loads them by FFI (`board/src/Bridge/Types/Tokens.js`); the bridge serves counts under
ids. No UI change. M8's files do not overlap (branched from origin/main).

## What moves

- The part words (`PARTS` label and help), the item labels (`ITEMS[*].label`) and the method's sentences (`METHOD`):
  now `views/tokens.mjs` (`partLabel`, `partHelp`, `itemLabel`, `METHOD`). An id with no words shows as the id, as before.
- The board names each part and item from its id; a served `label` / `help` / non-empty `method` (an older bridge,
  or a report file it wrote before this change) still wins, so either order of updates shows the same words.
- The CLI (`tools/token-report.mjs reportText`) reads the same words from `views/tokens.mjs`.

## What stays in the bridge, on purpose

- The audit's "grouping of counts": the report still groups items into parts, sums them and sorts them by cost. The
  per-part `overhead` and the `sources` rows are sums under the overhead weights, which are the counting method (pace
  and the token gate read the same report); moving them would put the method in two places. Only words move.
- `ITEMS` keeps `part`, `weight`, `switch` and `wakes`: they decide how a call is booked. `PARTS` keeps the ids and
  their order.
- `method: {}` stays in the report as an empty object: an app's bundled board older than this change requires the key
  to decode the report (it then shows ids and no method lines until the app is updated, instead of no report at all).

## Data on the board

Checked: GET /v1/tokens serves every part's and item's `id`, which is all the words need. Swift (BoardRelay) only relays
the route; no other client renders it.

## Fixtures

- `board/test/fixtures/tokens.json` (the board's copy of GET /v1/tokens) now has no labels, help or method lines, as the
  bridge serves it; TokensSpec checks the board names parts, items and the method from views, and a served label wins.
- `tests/tokens-report.test.mjs`: the served report has ids and no words; `views/tokens.mjs` names every item and part.

## Proof

An old-vs-new comparison (old `summarize` labels vs `views/tokens.mjs` over every id plus unknown ids, and the CLI text);
headless pictures and the text of Settings > Tokens before and after on a throwaway dev bridge (board/tools/dev.mjs)
with made-up transcripts; the suites for the touched files.

Result: 502 old-vs-new comparisons the same (every label and unknown id, 400 random `summarize` runs, 15 real reads at
several cut-offs, the CLI text byte for byte). The Tokens tab at 390 and 1194 px, closed and with every fold open: the
pictures are byte-identical before and after, and so is the tab's text. The old table named Object's own keys
(`toString`) `undefined`; the new one names them by the id (never a real id). bridge/tokens.mjs: 442 to 425 lines, and
every word of the report gone from it (about 50 lines of words are now views/tokens.mjs).
