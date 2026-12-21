# Thin bridge M4: the changes tree moves to the board (to-do #2045)

Audit: docs/plans/2026-12-21-bridge-audit.md, row M4. Same method as M8 and M2: the pure tree functions go to
`views/changes.mjs`; the board runs them by FFI (`board/src/Bridge/Types/Change.js`) over the served rows; the bridge
serves the same fields, made by the same file, for its other clients. No UI change.

## The audit's claims, checked

- "`changesView` tree, order, `look`, `retarget`, `then`, depth, ~70 lines, MOVE": true. With the parent rule
  (`changesParents`), `kids` and `orphan` it is ~100 lines. `changesParents` is also what the filters' pins walk
  (`changePins`, stays), so the bridge imports it from views/changes.mjs: one copy.
- "`changeFix` and pins/filters STAY": true. `fix` feeds auto-fix (bridge/autofix.mjs), pins decide what the sweep removes.
- "Risk: CLI `--change-list` uses served order and depth": true, and it reads `kids`, `then`, `orphan`, `retarget`,
  `look` too. Missed by the audit: the legacy Swift panels decode every tree field, termboard reads `look` and `role`,
  and the board's MR graph reads `kids`. The board never read `then`.
- `role` is not moved: the served default (none stored = "mine") stays the bridge's, and the board keeps its rule that a
  row served with no role is "unknown" (nobody's, no Fix it), which the contract checks.

## What moves (views/changes.mjs)

| Rule | Board | Bridge |
|---|---|---|
| The parent a row is drawn under (stored parent, else the same-repo row whose source is its target; loops cut) | `decodeChangesPage` runs `changesTree` over the served rows | `changesView` runs the same `changesTree`; `changePins` uses `changesParents` |
| The order (live trees first, role, a look first, newest; ended by endedAt) | same | same |
| `depth`, `kids`, `orphan`, `then`, `retarget`, `look` | made by the board; the served ones are not read | served as before |
| `ref` (`changeRef`) | made from the served row (equal to the served one) | re-exported |

## Who still reads the served fields (kept in the API)

- `depth`, `kids`, `orphan`, `then`, `retarget`, `look`, the order: the CLI's `--change-list` (`changesText`), the
  legacy Swift Changes panel (`swift/Sources/BridgeChat/ChangesStore.swift`, `ChangesPanel.swift`) and its tests.
- `look`, `role`, `ref`: termboard's MRs block. `role`: auto-fix's overlay (bridge/autofix.mjs), the board.
- Siri (ChatIntents) and watcher lines read no change tree field (the Changes watcher's report names id, state, url).

## Edges

- The parent rule took the rows in changes.json's order, which the board does not have (it gets the served order). Two
  cases hung on that order: two merged rows on the same branch that ended in the same millisecond (the one stored first
  was the parent), and a loop (only by hand-editing, or two rows whose branches name each other; the walk started from
  the row stored first). Both now take the rows in id order, on the bridge and the board alike, so the tree is the same
  whatever order the rows come in. The served tree changes the same way, only in those cases (1 of 2000 seeded random
  boxes; 0 of 2000 when stored in id order).
- Rows the bridge never sends: two with one id are drawn once (the bridge's own tree keeps one too); an entry with no
  string id goes after the rows (it never decoded before either).
- Against an older bridge that served the tree by an older rule (before #1997's fork rule, say), the board now draws
  this board's tree. The row's role stays the served one (none served: "unknown", as before).

## Proof

- tests/change-views.test.mjs: the board's FFI over the served rows, in any order, gives the bridge's served tree.
- Board ServedContractSpec: a new contract case (`changeTree`: stacks, retarget, parent closed, orphan, a loop, roles,
  ended trees), decoded reversed and rotated, equals the bridge's served fields and order.
- Before/after headless Chromium pictures and row texts of the PRs lane at 1280 and 390 px, compared.
