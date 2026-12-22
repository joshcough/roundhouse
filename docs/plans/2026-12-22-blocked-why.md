# Blocked rows say why (to-do #2195)

Ask (#2074): a blocked row must say why it is blocked, at a glance, and the reason must not be greyed out.

## Today

- `board/src/Component/TodosPanel.purs` draws the waiting rows under one "Blocked N" header (a fold button), each row
  with class `blocked`; `board/static/board.css` `.row.blocked { opacity: .55 }` greys the whole row, reason and all.
- The reason is only the wait chips in the meta line ("waits on #3 Title", "from Jan 10 00:00"). On a closed row the
  meta is one line and what does not fit is hidden behind "+N" (to-do #1272), so the reason is often hidden.

## What a served open row holds (GET /v1/todos)

`waits`: `{notBefore, label}` (a date), `{todo, title}`, `{agent, label, problem?}`, `{change, label (the ref only),
problem?}`. A change's title is never served on /v1/todos (privacy rule); the board has it from GET /v1/changes. So no
bridge change: every fact is already on the board.

## Plan

- `views/todos.mjs` `blockedWhy(row, {now, zone, changes, one})`: `{dated, short, lines: [{text, target, warn}]}`.
  - short (closed card): "Waits until Jan 10", "Waits on #2194", "Waits on #2194, #2196", "Waits on agent x",
    "Waits on PR #462", joined with " · " ("Waits on #2194 · until Jan 10"); a problem adds " (failed)".
  - lines (opened row, first thing): one per wait: "Waits on #2194 Title", "Waits on agent x · failed",
    "Waits on PR #462 Title", "Waits until Jan 10 00:00" (device zone, year when not this year's).
  - dated: the row waits only on a date.
- Board: a `why` line under the head on every waiting row (short when closed, the lines when opened); the wait and
  date chips leave the meta (the why line jumps to the same rows). CSS greys the row's other parts, never `.why`.
- Rows that wait only on a date get their own header, "Scheduled N" (foldable, its own fold), after Blocked: they are
  not blocked by anything, they start on a date. Not "Later": that is the name of the parked tab (story #253).

## Tests

- tests/todo-views.test.mjs: blockedWhy for a date, one row, two rows, an agent, a change (with and without its title),
  a problem, a mix.
- board spec: the why line on closed and opened rows, the Scheduled header, the chips gone from the meta.
