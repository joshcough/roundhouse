# Thin bridge M9: the chat thread's order and the Ask words move to the board (to-do #2045)

Audit: docs/plans/2026-12-21-bridge-audit.md, row M9. Same method as M2, M4 and M5: the pure parts go to a shared
file, `views/thread.mjs`; the board runs them by FFI; the bridge calls the same file for what it still serves.
Built on #458 (thin-m5, open), which has main merged in.

## The audit's claims, checked

| Claim | Checked | What happens |
|---|---|---|
| `boardThread` merge/sort is view work | Partly. The board already merges and sorts the rows itself (ChatHelpers `mergeRows`: it keeps older pages and folds each poll in). But the bridge's sort is not only view: the window (`limit`), the page (`before`), `more` and the `rev` hash are cut from the sorted list, and history.mjs `threadPage` and transcript.mjs use the same order | ONE RULE: `threadOrder` (time, then kind, then id) in views/thread.mjs. boardThread, transcript.mjs (`rowOrder`) and the board's `mergeRows` all use it. The server's sort STAYS (paging) |
| (not in the audit) the Ask row's words | True. A ❓ on a Work row is served as his message with the words "❓ What is going on with this job?" made by the bridge, and the board strips the ❓ again (ChatHelpers `askText`). server.mjs `starTarget` has a third copy | MOVE: `askWords(work)` in views/thread.mjs. The row now also carries `ask: "job" \| "agent"`; the board makes the words from it. The served `text` stays, made by the same file |
| `tickText` | Overstated. It decides what a poll sends to whom (no words for the caller's own rows, 4000-character cap): data and bandwidth, not view | STAYS |
| `deviceLabel` | Overstated. `originOf` stamps `origin.label` on the row when it is written, from facts not stored (the Mac app's shell flag, a relay device's kind, this Mac); the board cannot make it later | STAYS |
| The per-app filter and the caller's-thread-only rule stay | True | unchanged |

## Who reads the thread's fields (all kept)

- The board (web, the app's bundled board through BoardRelay, the Mac browser): every field.
- An older bundled board in an app build: `text` of the Ask row (with the ❓, which it strips if it has `askText`).
- Android shell (android/web/shell.js): the notes' `kind`, `id`, `text`, `images`, for its notification line.
- The app's native chat, CLI, Siri, the watcher lines and the relay do not read /v1/board/thread: the native chat reads
  /v1/inbox ticks (`tickText`, unchanged); the relay only carries the route (PUSH_PATHS) and the delta log keys rows by
  `kind:id`.
- The Starred list (/v1/board/stars) still serves the Ask star's words, made by `askWords`.

## Edges

- Two rows of one kind in the same millisecond: the board ordered them by the string "m10" < "m9"; now by number, as
  the bridge always did. Never seen in practice; no visible change otherwise.
- An older bridge (no `ask`): the board strips the ❓ as before.

## Proof

- tests/thread-views.test.mjs: the shared order equals the old one on shuffled rows; boardThread serves `ask` and the
  same words; transcript's order is the shared one.
- Board specs (a ThreadViewsSpec: mergeRows' order, the Ask words from `ask` and from an older bridge's text).
- Before/after headless Chromium row texts and pictures of the Chat lane at 1280 and 390 px with a made-up thread
  (replies, questions, drafts, reactions, an Ask), one seeded state copied for each run. The log is scrolled to its
  end before the picture: the first load's own scroll stops at a different place from run to run (the picture's late
  height), on the old build as on the new.
