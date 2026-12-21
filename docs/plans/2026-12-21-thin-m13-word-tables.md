# Thin bridge M13: the small word tables (to-do #2036)

Audit: docs/plans/2026-12-21-bridge-audit.md, row M13. Same method as M7/M10/M6/M8/M11 (PRs #408-#410, #427, #429):
words go to `views/*.mjs`, the board loads them by FFI. No UI change. Branched from origin/main: M8 and M11 touch none
of these files.

## What moves

- `settings.mjs settingsView`'s `from` (where a value came from, in his words; the `FROM_TEXT` table). The bridge
  serves `source` (flag | file | env | default) and no longer `from`. The words are now `views/settings.mjs`
  (`sourceText`); the board's `Bridge.Types.BridgeSettings.sourceText` loads them by FFI instead of its own copy.
- Older clients are safe: the board (every bundled version) decodes `from` as `strOr (sourceText source)`, and the
  Swift app (`BridgeAdminView.Setting.fromText`) already falls back to the same words when `from` is absent. A served
  `from` (an older bridge) still wins on both.

## What stays in the bridge, on purpose (checked against the audit's claim)

- `catchup.mjs CATCH_UP_WORDS`: never served. The board already has its own words (`TodosHelpers.catchUpWhy`); the
  bridge's table words the decisions files it writes (`decisions.mjs decisionEntry`) and the one-off CLI
  `tools/catchup-migrate.mjs`.
- `recur.mjs everyText`: the canonical schedule is stored on the row (`every.text`), in each run's stored note, and in
  the served `repeat` chip text that the Swift app draws as served (`TodosStore` repeat chip). The board has no
  schedule numbers to rebuild it from.
- `settings.mjs` `label` / `help`: the Swift app requires `label` to decode a setting and shows `help`; the bridge's own
  refusals name the setting by its label (`settingsChange`).
- `codehost.mjs codeHostView` labels: the bridge words its own messages with them (`codeHostLoad`'s `bad`, the console
  lines, `host.label` in GET /v1/watchers); an older bundled board shows the served label (else the bare id).
- `stars.mjs starsView`: `plainWords` is also the search snippet maker (`search.mjs`), and the 280-character cut keeps
  the served list small; an older board shows the served text as is.

## Fixtures

- `board/test/Test/BridgeSettingsSpec.purs` already serves rows with and without `from` and checks both words show.
- `tests/bridge-settings.test.mjs`: the served view has no `from`; `views/settings.mjs` words every source.
- `tests/contract/served.json` has no settings section (unchanged).

## Proof

Old-vs-new comparison (old `FROM_TEXT[source] || FROM_TEXT.default` vs `views/settings.mjs sourceText` vs the board's
old PureScript table, over every source plus unknown and odd values); headless shots of Settings > Bridge with "The
rest" open, before and after, on a throwaway dev bridge; the suites for the touched files.

Result: 2014 old-vs-new comparisons the same (2000 random flag/file/env/default mixes through the whole settings view,
words and every other key; 10 odd sources against both old tables; the shots' text at 390 and 1194 px with the
address, state folder, start time and commit masked). The shots show file, env and default rows worded the same before
and after. board 844/844, tests/bridge-settings.test.mjs 15/15. bridge/settings.mjs: 3 lines fewer and no words of
where a value came from left in it; the move is small because the rest of M13 has to stay (above).
