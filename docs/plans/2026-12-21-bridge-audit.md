# Bridge audit: what could move to the clients (to-do #1901)

Read-only audit of `bridge/*.mjs` at origin/main 1772b3f5. Question (chat #1826): how much of the bridge is view
logic the board could do itself?

## Short answer

- The bridge is 21,636 lines. About **1,150 lines (~5%)** are view logic served to the board: wording, tones, sorting,
  grouping, joins and formatting. They are a fair **move candidate**.
- About **1,550 lines** in `bridge/` are already client code. They run in the CLI process, not the server: the CLI
  parser, the terminal board, `--todo-list` text, feedback and the proof-note checks. They don't make the server bigger.
  They could move to `tools/` for clarity, but that saves the server nothing.
- The other ~18,900 lines **stay**. They are state the bridge owns (to-dos, agents, changes, stars, settings),
  things only the Mac can reach (git, gh/glab, `ps`/`lsof`, tmux, transcripts, files), Claude sessions,
  approvals/grants, push (APNs, Live Activity, Mac notices) and the relays.
- **Why the words are in the bridge now:** the convention audit (B1/B2, to-do #179; `served.mjs`) put them there on
  purpose. At the time three renderers (board, native Swift panels, terminal) disagreed. That reason has mostly gone:
  the iPad app is now a board shell (`app/App/Sources/BoardShell.swift`), and the native panels in `swift/` are
  legacy. The JS renderers left are the CLI and termboard, and they live in `bridge/`.
- **How to move without drift:** don't rewrite each rule in PureScript. Move the pure view functions into a shared JS
  folder (for example `views/`). The board loads them through FFI (it already has 16 FFI `.js` files), and the CLI and
  termboard import the same files. The bridge then serves raw facts, and the contract fixtures
  (`tests/contract/served.json`) keep checking the same functions.
- **Keep in the bridge:** anything push, badge, Live Activity, awake, queue or auto-fix reads. That means an agent
  row's `group`/`kind`, `counts.forYou`, `needsYou`, `liveWorkerRows`, `changeFix`, `storyState`/`next`, `cardtext`
  and `activity`. Moving those would leave two copies of the rule on the push path.

## Table: move candidates

| # | Area (file: part) | Lines | Stays/Move | Why | Risk | Effort |
|---|---|---|---|---|---|---|
| M1 | `agents.mjs`: `agentShowOwn` line text, tone, bar, `{last}` tokens; `shown()` view fields; `agentRank`/`rankHold`; `agentActions` | ~170 of ~215 | MOVE (wording/tone/rank); `group`/`kind` STAY | Pure wording from row facts. `group` feeds `needsYou`, badge, awake and Live Activity, so it stays | High: termboard reads `show.line`; ServedContract and AgentsTests (Swift, legacy); every Work row changes | L |
| M2 | `todos.mjs`: `todosView` sort/`ord`/`depth`, `todoChips` text, `todoStatus` text/tone, `todoRepeatText`, `todoIdleText`, `notBeforeText` in served fields, `todoTab`, `todoActions`, `TODO_SOURCE_TAGS` | ~180 of ~235 | MOVE; `counts.forYou`/`todoWaitsOnHim`/`todoTurn` STAY | Sorting and words from data the board already has. The badge and "Your turn" push need `forYou`, so it stays | Medium: CLI `--todo-list` prints in served order; check `ChatIntents` (Siri) and widgets read only `counts` | M–L |
| M3 | `todos.mjs`: `todosGraph` (GET /v1/todos/graph) | ~63 | MOVE | Builds nodes and edges from to-dos and agents, which the board already holds | Low–Med: legacy Swift `TodoGraph.swift` calls the route; keep the route until that is gone | M |
| M4 | `changes.mjs`: `changesView` tree, order, `look`, `retarget`, `then`, depth | ~70 | MOVE; `changeFix` and pins/filters STAY | Pure tree layout over the rows. `changeFix` feeds auto-fix, and the filters are shared state | Medium: CLI `--change-list` text uses served order and depth | M |
| M5 | `served.mjs`: `aiText`, `spanText`/`agoText`, `shownText`, `usageWarningText`, `noticesOf`, `pctText`/`groupedText` | ~100 of 132 | MOVE (error codes STAY) | Formatting and words, already contract-tested on both sides | Medium: this undoes B1 on purpose; ServedContractSpec.purs and ServedContractTests.swift move with it | S–M |
| M6 | `transcript.mjs`: Save transcript Markdown | ~90 of 106 | MOVE (paging over the archive STAYS) | The board can build Markdown from `/v1/board/thread?before=` pages | Low: board only | S–M |
| M7 | `qr.mjs`: QR encoder for phone pairing | 115 | MOVE | The route already serves the payload `text`; the board can draw the QR itself | Low: Mac board only | S |
| M8 | Watcher sheet: `server.mjs watcherCard` join (~32), `watchers.mjs watchersViewAll` group sort (~20), `watcherAbout` words (~40), `offHostText` | ~90 | MOVE (schedule, history and output STAY) | A join over to-dos and agents the board already has, plus wording | Low: board only | M |
| M9 | `board.mjs`: `boardThread` merge/sort, `tickText`, `deviceLabel` | ~40 of ~70 | PARTIAL | Merging two lists by time is view work. The per-app filter and the caller's-thread-only rule stay (privacy) | Medium: old app builds poll ticks | M |
| M10 | `plan-usage.mjs`: `usageView`, `windowLabel`, `shortLine` | ~45 | MOVE (reading, merging and pacing STAY) | Labels and formatting | Low | S |
| M11 | `tokens.mjs`: `ITEMS`/`PARTS` labels and `summarize` presentation | ~60 of 441 | MOVE (transcript reading STAYS) | Label table and grouping of counts | Low | S |
| M12 | `search.mjs` | 0 of 165 | STAY | The chat part reads the archive and the agents archive, which only the server has. Splitting saves little | n/a | n/a |
| M13 | Small word tables: `catchup.mjs CATCH_UP_WORDS`, `recur.mjs everyText`, `codehost.mjs codeHostView`, `settings.mjs settingsView` labels, `stars.mjs starsView` | ~40 | MOVE, opportunistic | Words only | Low | S |

**Move total: ~1,150 lines** (M1 to M11 and M13).

## Table: stays (by group)

| Area | Lines | Why it stays |
|---|---|---|
| `server.mjs` server core: chat jobs, sessions, the ear/watcher, owed rows, routes, auth, CORS | ~5,300 (lines 1389–6266) | Claude sessions, processes, files, auth. The route bodies are thin glue to the stores. (The CLI part, lines ~430–1388, is listed separately below) |
| `agents.mjs` store, hooks, reconcile, ps/lsof, stalls, tasks, worktrees, counts | ~2,270 | Owned state plus process facts. `group`/`kind`/`needsYou` feed push and badge |
| `todos.mjs` store, actions, sync, questions, settle, idle, lanes | ~2,140 | Owned state. `todoTurn`/`forYou` feed push and the queue |
| `watchers.mjs` scheduler, config, history, output | ~920 | Runs jobs on the Mac |
| `phonerelay.mjs`, `localrelay.mjs`, `apns.mjs`, `activity.mjs`, `notify.mjs`, `macconfirm.mjs`, `cardtext.mjs` | ~1,770 | Push, relay crypto and native dialogs. Card text is shared with push |
| `changes.mjs` store, filters, pins, sweep | ~430 | Owned state. `changeFix` feeds auto-fix |
| `addons.mjs`, `addon-jobs.mjs` | ~555 | Loads code and runs installers |
| `board.mjs` gating (keys, CSP, route lists, rate gates) | ~395 | Security |
| `diff`, `worktrees`, `lockwaits`, `compact`, `awake`, `agent-output`, `workcheck`, `reports`, `mergequeue`, `autofix`, `queue`, `peer` | ~2,050 | git/gh, tmux, caffeinate, ps, the AI's wake lines |
| `codehost`, `glab`, `cfusage`, `jira`, `stories-store`, `tokens` (reading), `usage`, `plan-usage` (reading), `pace`, `token-switches` | ~1,550 | Credentials, outside APIs, transcript reading, paced worker cap |
| `stars`, `tabs`, `dismissed`, `settings`, `decisions`, `history`, `files`, `delta`, `redact`, `actor`, `receipt`, `user-name`, `transcript`/`search` paging | ~1,000 | Shared state across devices; security; sync protocol |

## Already client code (CLI process, not the server)

| Area | Lines | Note |
|---|---|---|
| `server.mjs` CLI part: arg helpers and the `main()` client commands (lines ~430–1388) | ~960 | Runs in `tools/bridge.mjs`. Could be split into its own file for clarity |
| `cli.mjs`, `termboard.mjs`, `feedback.mjs`, `proof-note.mjs`, `stdio.mjs`, `todosText`/`changesText`/`storiesText`/`listText` | ~590 | Already the CLI's own code. termboard is a fourth renderer of M1, M2 and M4 |

## Totals

- bridge/*.mjs: **21,636 lines**
- Move candidates: **~1,150 (~5%)**
- Already CLI-side (not server): **~1,550 (~7%)**
- Stays in the server: **~18,900 (~87%)**

## Suggested order (biggest win, lowest risk first)

1. **M7 QR to the board** (S, low). An easy first move that proves the FFI path.
2. **M6 transcript Markdown to the board** (S–M, low).
3. **M8 watcher sheet join and words** (M, low): drops a 32-line server join.
4. **Set up a shared `views/` JS folder** (FFI in the board, imported by the CLI and termboard), then **M5 served words**
   (S–M, med). Contract fixtures move with it. The later moves all build on this folder.
5. **M3 todo graph** (M, low–med) once the legacy Swift TodoGraph is confirmed unused.
6. **M2 todo view words and sort** (M–L, med): a large one, with `forYou`/`turn` kept on the server.
7. **M4 changes tree** (M, med).
8. **M1 agent row lines** (L, high): the biggest single piece of view logic. Do it last, once the shared `views/`
   folder has been proven. Keep `group`/`kind` served.
9. Opportunistic: M10, M11 and M13 when nearby code is touched.

Not worth moving: `search.mjs` (needs the archives), `cardtext.mjs` (push and Mac dialog), `activity.mjs` (Lock
Screen), and the parts of `storiesView` the queue reads.

## Closing note (2026-12-22, to-do #2181)

Every row of the move table has been done or kept on purpose. The shared folder is `views/` (12 files); the board loads
each through FFI, and the bridge serves its old fields made by the same functions for the CLI, termboard, Siri and the
legacy Swift panels. So the API did not get smaller. What changed is that the wording now has one home. Each move's plan
in docs/plans/ lists what it kept and who reads it.

| # | Outcome | PR | Kept in the bridge on purpose (why) |
|---|---|---|---|
| M1 | Done: a Work row's sentence, tone, step flag, bar, taps and request line (`views/agents.mjs`); the bridge serves the case and its facts as `say` | this PR (thin-m1) | Picking the case (`group`, `kind`) reads the store, the other rows and the clock, and push, badge, counts, awake, Live Activity and the watcher lines need it. `rank` and its hold are stored state the sweep moves. The `{last}` times are store facts |
| M2 | Done: To do order, tab, tag, taps, status (`views/todos.mjs`) | #455 | `turn`/`forYou`/waits (push, badge, queue, Siri); `idle.text`/`stale` (the CLI and the TODO IDLE line) |
| M3 | Kept | (#455's plan) | `todosGraph` needs the done to-dos and gone agents that the served rows leave out. Moving it would mean serving more, and the legacy Swift TodoGraph calls the route |
| M4 | Done: Changes tree (`views/changes.mjs`) | #456 | `changeFix`, pins and filters (auto-fix, shared state) |
| M5 | Done: AI-state, span and usage words (`views/words.mjs`); To do chip times in the device's zone | #458 | `shownText` and the notices list (the raw text and `since` are never served) |
| M6 | Done: Save transcript Markdown (`views/transcript.mjs`) | #410 | Paging over the archive |
| M7 | Done: pairing QR drawn by the board (`views/qr.mjs`) | #408 | The payload text |
| M8 | Done: watcher sheet words and group order (`views/watchers.mjs`) | #427 | Schedule, history and output |
| M9 | Done: thread order and the Ask row's words (`views/thread.mjs`) | #459 | `tickText` (what a poll sends to whom), `deviceLabel` (stamped when the row is written), the per-app and caller's-thread filters (privacy) |
| M10 | Done: plan usage labels, order and status line (`views/plan-usage.mjs`), pace words | #409, #461 | Reading, merging and pacing; `pacedLimit` (the queue) |
| M11 | Done: token report words (`views/tokens.mjs`) | #429 | The grouping and sums (the counting method the pace and the token gate read) |
| M12 | Kept, as the audit said | none | Search reads archives that only the server has |
| M13 | Done in part: a setting's source words (`views/settings.mjs`) | #433 | `CATCH_UP_WORDS` (never served), `everyText` (stored on the row), setting `label`/`help` (Swift decodes them, refusals name them), `codeHostView` labels (the bridge's own messages), `starsView` (also the search snippet) |

Also left in the bridge, as the audit said: `cardtext.mjs` (push and the Mac dialog), `activity.mjs` (Lock Screen), and
the parts of `storiesView` the queue reads. When the legacy Swift panels go, the served word fields they alone read can
be dropped. The plans list these fields: `show.line`/`tone`/`step`/`bar`, `actions`, `request.line`, to-do `tag`/
`actions`/`ord`/`tab`/`status`/`depth`, and the change tree fields.
