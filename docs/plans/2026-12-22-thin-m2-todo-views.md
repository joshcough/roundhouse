# Thin bridge M2/M3: the To do views move to the board (to-do #2045)

Audit: docs/plans/2026-12-21-bridge-audit.md, rows M2 and M3. Same method as M7, M10, M6, M8, M11, M13: the pure view
functions go to `views/todos.mjs`; the board loads them by FFI (`board/src/Bridge/Types/Todo.js`) and makes them from
the served row. Built on PR #452 (each tab's number is the rows its list holds, `TodosHelpers.rowCount`): untouched. No
UI change.

## What moves (views/todos.mjs; the board makes it, the bridge no longer has its own copy)

| Rule | Was | Board | Bridge |
|---|---|---|---|
| The order: ready (priority, hand order, newest), blocked by depth, done by tick | `todosView` sort + `depth` | `decodeTodosPage` sorts the served rows (`sortTodosJson`) | sorts with the same `sortTodos` |
| The tab (from `turn`, `done`, `unseen`) | `todoTab` | `decodeTodo` (`todoViewOf`) | `todoTab` = views over `todoTurn` |
| The tag (`TODO_SOURCE_TAGS`, Jira, Follow-up) | `todoTag` | `todoViewOf` | re-exported |
| The hand actions and their refusal sentences | `todoActions`, `todoHandRefusal` | `todoViewOf` (`servedFacts`) | same rule over `handFacts(stored row)` |
| The status chip | `todoStatus` | `todoViewOf` | re-exported |
| A parked row's tag ("For you" / "For Claude") | `later.tag` | `laterTagOf later.for` | `laterTag` |

The board no longer reads the served `tag`, `actions`, `ord`, `tab`, `status`, `depth` or `later.tag`, nor the served
order. Proof that it makes the same values: `tests/todo-views.test.mjs` (every row of the contract seed and of a box of
chains, priorities, hand order, a cycle, parked and done rows, before and after taps, in any order) and the board's
ServedContractSpec (its rows equal the bridge's `expect`; a reversed and a rotated page come out in the same order).

## Who still reads the served fields (kept in the API, made by views/todos.mjs)

- `tag`, `actions`, `ord`, `tab`, `status`, `chips`, the order: the legacy Swift panels (`swift/Sources/BridgeChat/
  TodosStore.swift`) and their `ServedContractTests.swift`, which CI runs. The app ships only the board shell; drop
  these fields when the Swift panels go.
- `blocked`, `kind`, `done`: Siri's "What needs me?" (`app/App/Sources/ChatIntents.swift`). Not moved.
- `tab`, `later.tag`: the CLI (`server.mjs`, --todo-later / --todo-now answers). The served order: the CLI's
  --todo-list and the terminal board.
- `depth`: nothing outside the bridge now; kept while the Swift panels decode it.

## What stays in the bridge, on purpose (the audit overstated these)

- `turn`, `counts.forYou`, `blocked`, the waits: push, the badge, the queue and Siri read them.
- The chips' words and every time word (`notBeforeText` in a wait's label and the chips, `todoRepeatText`, `runOf.text`):
  they are in the Mac's time zone, and a change chip's noun is changes.json's `names.one`. The board's clock is the
  device's zone and its change noun comes from the code host, so moving them would change the words on a device in
  another zone or on a GitHub bridge. Needs a decision (device zone or the Mac's) before it moves.
- `idle.text` and `stale[].text`: the CLI and the TODO IDLE line read them; a "Still want these?" row names other rows'
  idle words, which a board narrowed to one project does not hold. They can move with the time words.
- M3, `todosGraph` (GET /v1/todos/graph): not moved. It draws a done to-do an open row still waits on (ticked in the
  last 7 days) with its edge, and an agent that is gone from agents.json: the served rows strip `blockedBy` and serve
  only unfinished to-do waits, so the board does not hold either. Moving it means serving every open row's stored waits
  (more API, not less) and the agents' gone state. The legacy Swift TodoGraph calls the route too.

## Edges that change (the same on every client, since the rule is shared)

- A row from a source this board does not know (a newer bridge's, which never comes from the bridge that serves this
  board): the board now offers what this bridge's rule allows for it, Move to Later only (parking moves no outcome);
  before it drew the newer bridge's served taps. The bridge's own refusals are unchanged.
- A to-do cycle (only by hand-editing todos.json): the depths, and so the order of the rows in it and of rows that wait on
  it, are now worked out from the lowest id, so they are the same whatever order the rows come in (before: from the
  order in todos.json). The served `depth` and order change the same way.
- A follow-up whose question row is gone (pruned after 200 done rows, or deleted): the board tags it "Quick" (its served
  row has no `followUpOf`, and its colour was already Quick's); the bridge's served tag still says "Follow-up".
- An older bridge's row with no `actions`, `tag` or `status`: the board now uses views/todos.mjs (an open source row gets
  Dismiss; the status words are todoStatus's, not the board's old endedChip / questionStatus, which differ slightly); an
  older bridge with a served `tab` and no `turn` keeps its tab. Only against a bridge older than this board's own.

## Proof

- Headless Chromium before/after pictures and row texts of every To do tab (Needs you, Claude's work, Later, Catch up,
  Done) at 1280 px and 390 px (touch) on a throwaway dev bridge (board/tools/dev.mjs), compared.
- Board specs; tests/todo-views.test.mjs, the to-do tests, todo-groups and the contract tests, one file at a time.
