# Recurring to-dos (story #324)

A to-do that comes back on a schedule: `--todo-add "Check the backups" --every "daily 07:00"`. At each due time the
bridge makes the row ready and wakes Claude once (the existing TODO READY line); a tick records the finished run under
Done and re-arms the row. A schedule only ever makes a row ready. It never runs anything.

## The design in one page

**One readiness field.** A recurring row is an ordinary open row with `every` (the schedule) whose next due time is its
`notBefore` (to-do #211). So every reader of readiness that exists today (todoWaits, the view's blocked group and
counts, `--todo-list --ready`, the queue, the badge, the settle's `blk` → `readyAt` → TODO READY) works unchanged, and
"fires once" is the settle's existing one-time blocked → ready change.

**Stored** (`bridge/todos.mjs` row): `every: {kind: "span", ms, text}` or `{kind: "at", min, days?, text}` plus
`paused?: true`, `runs` (count), `lastRun?` (ms). `min` is minutes after local midnight; `days` a sorted list of 0-6
(Sunday 0), absent = every day; `text` is the canonical spelling built from the numbers, never the typed string.
Nothing else is stored: no command, no path, no URL. `notBefore` = the next due time (or the due time that fired).

**Syntax** (`parseEvery`, any case, spaces trimmed; anything else is a 400 that lists these forms):

| Typed | Stored text | Meaning |
|---|---|---|
| `30m`, `24h`, `2d`, `1w` (units m, min, h, d, w) | `30m`, `24h`, ... | a span in absolute ms; 15 min minimum, 366 days maximum |
| `daily 07:00` (also `7:00`) | `daily 07:00` | every day at that wall time, 24-hour clock |
| `mon 09:00`, `mon,wed,fri 09:00` | `mon 09:00`, `mon,wed,fri 09:00` | those weekdays (mon tue wed thu fri sat sun) |
| `weekdays 09:00`, `weekends 10:00` | `weekdays 09:00`, `weekends 10:00` | mon-fri, sat+sun |

**Next-time maths** (`nextDue(every, from)`, new file `bridge/recur.mjs`: pure, no imports, the bridge's local time):

- span: `from + ms`. Absolute: a `24h` row drifts an hour on the wall clock across a DST change. That is the rule.
- at: the first local wall time `HH:MM` on an allowed day that is strictly after `from`. Built per calendar day with
  `new Date(y, m, d + i, H, M)` for i = 0..7, never by adding 24 h, so `daily 07:00` stays 07:00 wall time across DST.
- A time that does not exist that day (spring forward, 02:30 in America/New_York on 2027-03-14): it fires once, the
  gap's length later (03:30), and is back at 02:30 the next day. (This is what the Date constructor answers.)
- A time that happens twice (fall back, 01:30 on 2027-11-07): it fires once, at the first of the two. The second is
  never a slot, because the day's candidate is the first one and it is already past.
- First due time at add: span = now + span; at = the first slot after now.

**Missed runs.** Nothing is queued per slot. A due time that passed while the Mac slept or the bridge was down is one
`notBefore` in the past: the first settle after wake finds the row ready once (one `readyAt`, one TODO READY). Slots
that pass while the row sits due and unticked are skipped. The next due time is always worked out at the tick, from
the tick's clock, never from the missed slot.

**Re-arm on tick.** One place: `todoTick`. When the row has `every`, it does not close the row. It:

1. adds a run record: a new born-done row `{id: ++box.next, title, kind, app, from, detail / why / steps / doneWhen and
   the ticked stepState as they stand, created: now, runOf: <row id>, run: <n>}` and ticks that with the plain tick
   (so doneAt, doneBy, doneNote, the Catch up rule and the caps apply as for any done row). Its doneNote starts
   `Run 3 of #41 · daily 07:00 · Dec 19 07:12` (then the caller's own note, if any);
2. re-arms the open row: `notBefore = nextDue(every, now)` (always from the tick's clock; review finding 1), `blk =
   true`, `runs++`, `lastRun = now`, and deletes
   `readyAt`, `pushedAt` (so a for-you row gets its "Your turn" push again), `work`, `ended`, `closedByStep`, and every
   step's done / by / at / value (owners, options and inputs stay);
3. answers the run record, so callers can name it.

Every tick path goes through it: a hand tick, `--todo-done`, the last step's tick, a worker's finished report
(workCheck: this is how a recurring for-claude row normally ends a run), todoAutoTick.

**Only a due row is ticked (review finding 1).** A tick of a recurring row whose time is still ahead, or that is
paused (`todoNotYet`), changes nothing: no run record, no re-arm, `todoTick` answers null. A tick must stay safe to
repeat, as it is on every other row (`t.done === done` → no change): the CLI resends `--todo-done` and `--todo-step`
after a failed fetch (`server.mjs` `retry: "safe"`), the coordinator ticks by hand a row its worker's report already
ticked, and a tap can land twice. Without this rule each repeat is a second run record and a skipped slot (a week,
on a weekly row), and there is no undo.

- `todosActOne` done and `stepSet` (a step tick, done true) on such a row: `{todo, changed: false, notDue: true}`.
- the settle (workCheck) and `todoAutoTick`: when `todoTick` answers null, delete the row's `work` (its worker
  ended; otherwise the same report is read on every settle), bump `rev`, and push nothing into `closed`.
- served: `done` is left out of `actions` and `stepTicks` is not served while the row is armed or paused, so no
  client draws a live box.
- to run it early: `--todo-not-before <id> none` (or Move to ready), then tick. To skip a slot: `--todo-not-before
  <id> <time>`.

- **Closes-on** is refused on a recurring row (add, `block`, `closes`: 400 "a recurring row is finished by its tick or
  its worker; a closes-on condition holds for good and would tick it on every settle").
- **Waiting on a recurring row** is refused (add and `block`: 400 "#41 repeats, it is never done; nothing can wait on
  it"). A recurring row may itself wait on other rows as before.
- `--every` with `--not-before` on the same add is refused (the schedule sets the first time). Later, the existing
  `notbefore` action moves only the next run; `none` (and the apps' "Move to ready") makes it due now.
- Kinds: for-you and for-claude, quick source only. A result, an `open` row, a question or a source's row: 400.
- **One check for both doors (review finding 2):** `everyRefusal(box, t)` holds every refusal above and is called by
  `todosAdd` and by the `every` action on an existing row. On an existing row it also refuses: a row another open row
  waits on ("#52 waits on it and would wait for good; --todo-unblock 52 first"), a row with closes-on, a watcher's
  row (`watch`: watcherRowsApply ticks and re-files it), a follow-up (`followUpOf`), a run record, a done row.

**Run records under Done.** Separate rows, not a list on the row: the Done tab, Catch up, seen, delete, the CLI's
`--todo-list --all` and the 200-done cap already work on rows. A row that repeats every 15 minutes must not push his
real done rows out, so each recurring row keeps only its newest 20 run records (`TODO_RUNS_KEEP`, oldest dropped at the
tick, before the general cap runs). A run record's `actions` are `["delete"]` only: undo is refused ("a finished run is
a record; to run #41 again now: --todo-not-before 41 none, or Move to ready"), so an un-tick can never make a twin open
row. Deleting a record removes that history line only. Deleting the recurring row leaves its records in Done.
A record's steps are a record too: `todoStepTickable` is false for a row with `runOf` (review finding 6), so no
client draws live step boxes on it and `step` is a 400 there.

**Pause, resume, delete.** Three actions, all with the row's id on the existing action route:

| Action | Who | Effect |
|---|---|---|
| `pause` | board, apps, CLI | the row's `paused = true` (on the row, not inside `every`: AC5's test allows `every` only its schedule keys), `blk = true`, `readyAt` deleted. A paused row waits (todoNotYet answers true), whatever its time. No-op when already paused. |
| `resume` | board, apps, CLI | `paused` deleted, `notBefore = nextDue(every, now)`: slots missed while paused are not run. |
| `drop` | board, apps, CLI | deletes a recurring row (400 on any other row, so the board still cannot delete ordinary rows). The apps' and CLI's plain `delete` works on it as on any row. |
| `every` {every: spec or "none"} | this Mac only | sets or changes the schedule of an open row (next time from now), or clears it: the row becomes an ordinary one-off row that keeps its current time. |

`pause` and `resume` join `TODO_HAND_ACTIONS` and `drop` too, so they are served in the row's `actions` only when they
would change it (pause: open, recurring, not paused; resume: paused; drop: recurring) and `todoHandRefusal` refuses
them on a row without `every`. `every` joins `TODO_LOCAL_ACTIONS`. `bridge/board.mjs` `BOARD_TODO_ACTIONS` gains
`pause`, `resume`, `drop` (no body fields).

**Served** (`todosView`, open recurring rows; every key absent on other rows, so they are served exactly as before):

- `repeat: {text: "daily 07:00", next?: <ms, armed>, due?: <ms, the time that fired>, paused?: true, runs, lastRun?}`
- one chip, first in `chips`: `{kind: "repeat", id: "<row id>", role: "repeats", text, tone: "plain"}` with text
  `daily 07:00 · next Dec 19 07:00` (armed), `daily 07:00 · due since Dec 19 07:00` (due; `· due now` when it has no
  time), `daily 07:00 · paused`. Times through `notBeforeText`. The plain "from ..." time chip is left out on a
  recurring row; `chips` is served for a recurring row even with no waits.
- while armed or paused: `notBefore` and the `{notBefore, label}` wait as today (label `next Dec 19 07:00` or
  `paused`; `notBefore` 0 when a paused row has none), so `blocked: true` and the row sits in its tab's waiting group
  and out of the counts. `every` itself is never served raw.
- run record (done row): `runOf: {todo, n, text}` with text `Run 3 · Dec 19 07:12` (the bridge's words, through
  `notBeforeText(doneAt)`); every client draws that text on the CLOSED row's line (review finding 5), since
  `doneNote` shows only on an opened row and all of a row's records share one title.
- the tick's answer (the action route): `run: {id, n}` beside `todo` (the re-armed row) when a run was recorded, and
  `notDue: true` when the row was not due (review finding 3).
- `--todo-list`: ` · repeats daily 07:00 · next Dec 19 07:00` (or `· paused`, `· due since ...`), in place of
  ` · not before ...` on a recurring row.

**AC5, the safety rule.** `every` is accepted as a string only (an object, an array or a number is a 400), is parsed
into numbers by one closed grammar, and is stored as numbers plus text rebuilt from them. `bridge/recur.mjs` imports
nothing. The settle stays pure: a due recurring row appears in its `ready` list and nowhere else; the server's only
reaction is the existing `todosReadyRows` (a terminal line, a push). The header comment's "no check:<command>" note
gains one line saying the same of schedules.

## Done-test

Every row below is a test in the named file; the build is done when all pass with the neighbours listed under Steps.

| AC | What proves it |
|---|---|
| AC1 | `tests/todo-recurring.test.mjs`: `todoArgs` turns `--todo-add T --every "daily 07:00"` (and `24h`, `mon 09:00`) into the POST body; `todosAdd` stores `every` + `notBefore`; `todosView` serves `repeat` and the repeats chip with `next <time>`; bad specs (`5m`, `daily 25:00`, `fooday 09:00`, `daily`, an object) are 400. `tests/cli-contract.test.mjs`: the new flags and commands. Board: `TodoRepeatSpec` draws the chip from the served row. |
| AC2 | Same file: with an injected clock, settle before the time answers `ready: []`; at the time `ready: [id]` once and a second settle answers `[]`; `todosAct done` leaves the row open with the next `notBefore`, `blk`, steps unticked, `runs: 1`, and adds one done row with `runOf`. A server-level case (the style of the TODO READY case in `tests/todo-not-before.test.mjs` or its nearest server test): one `todoready` terminal row per due time. |
| AC3 | Same file: a `daily 07:00` row, clock moved 3 days and 4 hours on, one settle: `ready` holds the id once, one `readyAt`; ten more settles add nothing; the tick sets `notBefore` to the first 07:00 after the tick's clock, and exactly one run record exists. Same for a `1h` span (next = tick + 1 h). A second `done` right after (the retry): `changed: false`, `notDue: true`, still one record, `notBefore` unmoved; the same for a repeated last-step tick, a tick while paused, and a settle whose linked worker is done while the row is armed (no record, `work` gone, no `closed`). |
| AC4 | Same file: `pause` (row waits past its time, chip `paused`, settle never readies it), `resume` (next from now), `drop` (row gone, records stay; 400 on a one-off row); served `actions` hold pause / resume / drop at the right times; each run record is a done row on tab `done` or `catchUp` with `doneAt` and the `Run n of #id · <spec> · <time>` note; the 21st run drops the oldest record; undo of a record is 400; a record serves `runOf.text` and no `stepTicks`; the `every` action is 400 on a row another row waits on, a row with closes-on and a watcher's row. `tests/board.test.mjs` (or the file that tests `boardTodoAction`): the board may post the three and nothing new besides. Board spec: Pause, Resume, Delete buttons appear from `actions` and post the action; a closed run record shows `runOf.text` and a plain done mark (never the "?" lead); an armed row shows no live tick box; ticking a due row leaves no Undo toast. |
| AC5 | Same file: the stored `every` has only the allowed keys for every accepted spec; a spec carrying shell text (`daily 07:00; rm -rf x`, `check:ls`, `$(x)`) is 400; `--every` beside `--closes-on check:...` stays refused; the settle's answer for a due row is exactly `{changed: true, ready: [id]}`; `bridge/recur.mjs` has no `import` line (read the source and assert). |
| AC6 | `tests/recur-maths.test.mjs`: runs the maths in a child process with `TZ=America/New_York` (and once with `TZ=UTC`): daily across 2027-03-14 and 2027-11-07 keeps 07:00 wall time (Mar 13 → 14 is 23 h apart, Nov 6 → 7 is 25 h); 02:30 on 2027-03-14 → 03:30 that day, 02:30 the next; 01:30 on 2027-11-07 → the first one, and a `from` between the two answers the next day; weekday sets, `weekdays`, week wrap, month and year ends; spans are exact ms across both changes. Missed-run and re-arm: the AC2 and AC3 cases above. |

## Sweep list

- Bridge: `bridge/recur.mjs` (new), `bridge/todos.mjs` (header comment, constants, todosAdd, todosActOne, todoTick,
  todoHandRefusal, todoActions, todoNotYet, todoChips, todosView, todosText, waitText / waitsLine, todoFacts,
  checkWaits / parseClosesOn refusals), `bridge/server.mjs` (todoArgs, help comment, the action route's caller check and
  its answers' printed lines, todosClosedRows ids), `bridge/board.mjs`.
- CLI: `bridge/cli.mjs` flag table, `docs/cli.md`, `tests/cli-contract.test.mjs`, `tests/docs-check.test.mjs`.
- Served contract: `tools/served-contract.mjs` seeds, `tests/contract/served.json` (a source file here: commit it),
  `tests/served-contract.test.mjs`, board `ServedContractSpec` / `FixturesSpec`.
- Board (PureScript): `board/src/Bridge/Types/Todo.purs` (decode `repeat`, `runOf`), `Component/TodosHelpers.purs`
  (chipsOf role word), `Component/RowActions.purs` (bar extras), `Component/Action.purs`, `Component/Board.purs`
  (handler, the tick's optimistic move), a new spec in `board/test/Test`. Never commit `bridge/board/`.
- App: gets the same board through `app/vendor/Board` (built on main only: nothing to commit). The native panel
  (`swift/Sources/BridgeChat/TodosStore.swift`, `TodosPanel.swift`): it draws every non-unblocks chip under "waits on".
- Terminal board: `bridge/termboard.mjs` `waitText` reads the wait's label already; check its line for a paused row.
- Other readers of `notBefore` to re-read, not necessarily change: `bridge/queue.mjs`, `tools/bridge-hook.mjs`,
  `todosGraph`, `todoIdle`, `todoDoorRefusal`, `staleSet`.
- Docs: `docs/cli.md`, `docs/architecture.md` section 7, `claude/skills/coordinator/SKILL.md` (the "Not before a time"
  bullet), `changelog.d/recurring.md`.

## Questions, each with the default used

1. Where is the next time kept? Default: in `notBefore`, so readiness has one answer.
2. Span minimum? Default 15 minutes (each fire wakes Claude and costs tokens), maximum 366 days.
3. A span row re-arms from the due time or the tick? Default: the tick (`24h` = a day after it was last finished).
4. Tick before the due time? Default (changed by the plan review, finding 1): it changes nothing; only a due row is
   ticked. Run it early by making it due first.
5. Run history: rows or a list on the row? Default: born-done rows linked by `runOf`, newest 20 kept per row.
6. Undo of a run? Default: refused; the remedy is to make the row due now.
7. What does delete mean? Default: the recurring row goes, its run records stay. From the board it is the new `drop`
   action (recurring rows only); one tap in the opened row, no confirm sheet (Claude can add it again; history stays).
8. Closes-on on a recurring row? Default: refused. A worker's finished report ends the run instead.
9. May a row wait on a recurring row? Default: refused.
10. Pause while due? Default: the row goes back to waiting; resume schedules from now and never runs what was missed.
11. Nonexistent and doubled local times? Default: the gap's length later, once; the first of the two, once.
12. Which rows may repeat? Default: for-you and for-claude quick rows. A for-you one sends its "Your turn" push at
    each due time.
13. A recurring row in Later? Default: allowed and silent, as Later is for every row.
14. Roles and words on old clients? Default: a new chip role `repeats`; a board or app that does not know it draws
    the chip with its own default word until it is rebuilt (the board and the vendored board rebuild on main).

## Steps

Each step: run its own test file with `node --test tests/<file>`; never the whole suite. Board: `cd board && npm test`,
then `node tools/built-files.mjs --restore` before any commit.

1. **[mechanical]** `bridge/recur.mjs`: `parseEvery(v)` (the table above; throws `{code: 400}` with the forms listed),
   `nextDue(every, from)`, `everyText(every)`, `EVERY_MIN_MS`, `EVERY_MAX_MS`. No imports.
   Test: `tests/recur-maths.test.mjs` (child process with `TZ` set through `env`, prints JSON, parent asserts). AC6.
2. **[mechanical]** `bridge/todos.mjs` add: `b.every` (string only) in `todosAdd` → `every` + `notBefore` + `blk`;
   the refusals (kind, source, with `notBefore`, with `closesOn`); `todoNotYet` true for a paused row; header comment
   section "Recurring (story #324)" documenting every field and rule above.
   Test: `tests/todo-recurring.test.mjs` add cases; `tests/todo-not-before.test.mjs` still passes. AC1, AC5.
3. **[judgment]** `todoTick` re-arm and the run record, as "Re-arm on tick" above. Split the existing body into the
   plain tick and the recurring branch; make it answer the record. Then walk every caller: `todosActOne` done (answer
   `{todo, changed, run}`), `stepSet` (no `closedByStep` on the re-armed row; `info.closed` stays false, add
   `info.ran`), the two auto ticks in `todosSettle` and `todoAutoTick` (push the record's id into `closed`, so
   `server.mjs` `todosClosedRows` finds a done row), dismiss and questions (never recurring: assert by the add
   refusals). The per-row cap of 20 records runs here. The not-due rule ("Only a due row is ticked") is part of this
   step: `todoTick` answers null for an armed or paused row and every caller above handles null.
   Test: `tests/todo-recurring.test.mjs` re-arm, steps reset, worker finish (a `work` row whose agent reports done),
   repeated tick, tick while armed, tick while paused, a done worker on an armed row, cap; `tests/agent-steps.test.mjs` and the closes-on test file still pass. AC2, AC3, AC6.
4. **[mechanical]** Actions in `todosActOne`: `pause`, `resume`, `drop`, `every`; `TODO_ACTIONS`, `TODO_HAND_ACTIONS`,
   `TODO_LOCAL_ACTIONS`, `todoHandRefusal`, `todoActions` (a run record: delete only; undo refused; no `done` while
   armed or paused); refuse a wait on a recurring row and closes-on on one (`block`, `closes`); `everyRefusal` shared
   by the add and the `every` action; `todoStepTickable` false for a run record.
   Test: `tests/todo-recurring.test.mjs` action cases. AC4.
5. **[judgment]** Served shape: `repeat`, the chip (first, replacing the time chip), wait labels, `runOf`, and the
   CLI words in `todosText` / `waitText` / `todoFacts`. Check each reader in the sweep list that takes a wait without
   `todo` or `change` to be an agent, so a paused wait (`notBefore: 0`) never reads as one.
   Test: `tests/todo-recurring.test.mjs` view cases; add seeds to `tools/served-contract.mjs` at the END of `todoSeed`
   (armed, due, paused, one run record) so existing ids and most `ord` values hold; regenerate
   `tests/contract/served.json` with `tests/served-contract.test.mjs`; fix what the new rows move in other fixtures'
   expectations rather than weakening them. AC1, AC4.
6. **[mechanical]** `bridge/server.mjs` + `bridge/cli.mjs`: `--every <spec>` on `--todo-add` (checked client-side with
   `parseEvery`, like `notBeforeArg`); `--todo-every <to-do> <spec>|none`, `--todo-pause <to-do>`,
   `--todo-resume <to-do>`; the printed answers ("to-do #41: repeats daily 07:00 · next Dec 19 07:00", "paused",
   "no longer repeats"); `--todo-done` and `--todo-step` on a recurring row (review finding 3: today they would print
   "to-do #41: open" and "not ticked · 0 of 3 ticked", which reads as a failed tick): the route passes `run` and
   `notDue` through, and the CLI prints "to-do #41: run 3 recorded (#57) · next Dec 20 07:00" or "to-do #41: not due
   (next Dec 20 07:00); nothing ticked"; the route's badge line also fires on `r.step.ran`;
   the help comment block near `--not-before`; in the action route, `every` is this-Mac-only via
   `TODO_LOCAL_ACTIONS` (nothing else to add). `docs/cli.md` lines for each.
   Test: `tests/cli-contract.test.mjs` rows, `tests/docs-check.test.mjs`, `todoArgs` cases in
   `tests/todo-recurring.test.mjs`. AC1.
7. **[mechanical]** `bridge/board.mjs`: `pause`, `resume`, `drop` in `BOARD_TODO_ACTIONS`, the 403 sentence updated;
   `server.mjs` passes them through (the board branch builds `b` from `r.action` already).
   Test: the `boardTodoAction` test file: the three pass with no extra fields; `delete`, `every`, `notbefore` still 403.
   One server-level case: a due row produces exactly one `todoready` terminal row, and none while paused. AC2, AC4.
8. **[judgment]** Board, small and in the To do panel's existing style (style guide: `nr/style-guide` README and
   tokens.json; `.chip` is Secondary, `.destructive` Destructive; no new colours or sizes):
   - `Todo.purs`: decode `repeat` and `runOf` (Maybe; absent from an older bridge).
   - `TodosHelpers.chipsOf`: role `repeats` → the dim word "repeats"; kind `repeat` has no jump (already so).
   - `RowActions.todoBar` extras, from `handActions` only: "Pause" / "Resume" (title: "No runs until you resume it" /
     "Next run is worked out from now") and "Delete" (destructive; title: "Stops repeating and deletes this row; its
     finished runs stay in Done"). New `Action` `RepeatTodo Int String`, handled in `Board.purs` on the pattern of
     `moveLater` (busy via `ticking`, the answer's row replaces the local one, `tickError` on failure).
   - The tick: find the `TickTodo` handler; when the row has `repeat`, do not move it to Done optimistically: keep it,
     mark it busy, and take the row from the answer (it comes back open with the next time). Set no Undo toast for
     it (review finding 4): `tick` sets `undo` on every success, and Undo on a re-armed row does nothing at the
     bridge while the run stays recorded.
   - The row's lead (`TodosPanel.purs` `row`): a row without `done` / `undo` in `actions` draws "?" with "the bridge
     does not let you mark this row done" today. That would be every run record on Done and every armed row. A row
     with `runOf` draws a plain, non-interactive done mark; a row with `repeat` and no `done` action draws a
     disabled empty box whose title is the repeats chip's text.
   - A run record on Done: draw `runOf.text` (dim) on the closed row's line (review finding 5); its note shows when
     opened, as today.
   Test: new `board/test/Test/TodoRepeatSpec.purs` (chip words for armed / due / paused, the three buttons from
   `actions`, the tick keeps the row) registered in `board/test/Main.purs`; `ServedContractSpec` green. Then the UI
   review: headless Chromium only, a separate reviewer walks it as a new user, plus a confirmation pass. AC1, AC4.
9. **[judgment]** Native panel (`swift/Sources/BridgeChat`): if `TodosPanel.swift` is still on a shipped screen, draw
   a `repeats` chip on its own line (not under "waits on", not removed by the "Move to ready" path that strips wait
   chips) and add Pause / Resume to the row's menu from `handActions`; Delete is there already; draw `runOf.text` on
   a record's line, and show no undo after ticking a row with `repeat`. If it is not shipped,
   only make sure decoding the new rows does not fail (`swift test` in `swift/`, no simulator) and say so in the PR.
10. **[mechanical]** `bridge/termboard.mjs`: check a paused and an armed row print sensible words; fix `waitText` only
    if they do not. `docs/architecture.md` section 7: three sentences on recurring rows and the safety rule.
    `claude/skills/coordinator/SKILL.md`: one bullet after "Not before a time": `--every`, what TODO READY means for
    such a row, that ticking re-arms it, and that a worker's `To-do: #n` line ends the run. `changelog.d/recurring.md`.
    Test: `tests/docs-check.test.mjs`, `tests/dev-skills-words.test.mjs` if it reads the skill.
11. **[mechanical]** Last pass: run each test file named above once more, `node tools/built-files.mjs --guard`, and
    check CI after the push.

## Plan review

Read against the code in this worktree on 2026-12-18. The build had already started when this was written
(`bridge/recur.mjs`, `tests/recur-maths.test.mjs`, and `todoRun` in `bridge/todos.mjs`): `todoRun` there still
implements the early tick that skips a slot and the tick of a paused row, which finding 1 removes. The plan text
above is already changed for every finding.

1. **A repeated tick records a second run and skips the next slot.** Every other row makes a second `done` a no-op
   (`todosActOne`: `t.done === done`), and callers rely on it: the CLI resends `--todo-done` and `--todo-step` after a
   failed fetch (`server.mjs` line 1159, `retry: "safe"`), the coordinator ticks by hand rows a worker's report has
   already ticked, a finished worker can be linked again by a late `launched` event. As written, each of those on a
   re-armed row is another run record plus `nextDue(every, notBefore)`: a weekly row loses a week, and undo is
   refused. Fix: only a due row is ticked ("Only a due row is ticked" above); re-arm is always `nextDue(every, now)`;
   no `done` action and no `stepTicks` served while armed or paused; a null tick in the settle drops the finished
   `work` link instead of reading the same report every minute. Question 4's default changed; "a paused row may
   still be ticked" removed.
2. **The `every` action walks past the add's refusals.** Add row A, make B wait on A, then `--todo-every A daily
   07:00`: B waits for good (a to-do wait ends only when its target is done or gone). The same door lets a schedule
   onto a row with closes-on (ticked on every settle), a watcher's row (`watcherRowsApply` ticks and re-files it) and
   a follow-up row. Fix: one `everyRefusal(box, t)` for `todosAdd` and the action, with the existing-row cases added.
3. **`--todo-done 41` prints "to-do #41: open".** `server.mjs` line 1198 prints from `j.todo.done`, and the route
   answers only `todo`; `--todo-step` on the last step prints "not ticked · 0 of 3 ticked". Both read as a tick that
   failed, which invites the repeat of finding 1. Fix: the route answers `run: {id, n}` / `notDue`, the CLI prints
   the run and the next time (step 6); the badge line in the route also fires on `r.step.ran`.
4. **The board's Undo toast lies after a tick.** `Board.purs` `tick` sets `undo` on every success; Undo then posts
   `undo` for the re-armed open row, which changes nothing while the run stays in Done. Fix: no Undo toast for a row
   with `repeat` (step 8; the native panel too, step 9).
5. **AC4's "with its time" is not met on the list.** `TodosPanel.purs` draws `doneNote` only on an opened row (line
   261) and "done ... ago" only on an opened Catch up row (line 253), so twenty records of one row are twenty
   identical titles. Also, a row with neither `done` nor `undo` in `actions` draws the "?" lead with "the bridge does
   not let you mark this row done" (line 140): that is every run record. Fix: serve `runOf.text` ("Run 3 · Dec 19
   07:12") and draw it on the closed row; a plain done mark for a record (step 8).
6. **A run record's steps are live.** `todoStepTickable` is true for it, so the board draws step boxes on a record;
   un-ticking one changes `stepState` and then calls `undo`, which throws the record's 400. Fix: not tickable when
   `runOf` is set.
7. **`paused` was stored in two places in the text** (`every.paused` in the action table, a row field under
   "Stored"), and AC5's test allows `every` only its schedule keys. Fix: on the row (as the build has it).

Not raised:

- The DST rules (02:30 → 03:30 once, 01:30 → the first one): checked against what the Date constructor answers; right.
- A `24h` span drifting an hour across DST: stated as the rule, fine.
- Times on the chip are the bridge Mac's local time with no zone shown: the same as today's "from Dec 14 21:00" chip.
- A for-you recurring row that Claude ticks goes to Catch up each run ("yours") and gets a decisions entry: the
  existing rule for his rows, correct here too.
- A due for-claude row left unticked for a day gets a TODO IDLE line, and a due row parked in Later reads "its date
  passed": the idle rule working as written, so Later is not fully silent (question 13).
- Move to ready on a paused row clears its time but it stays paused: harmless, Resume is beside it.
- An add with `--every` inside 10 minutes of a same-titled open row answers the old row (the duplicate rule) with no
  schedule; the CLI already says "already #n".
- Slots missed while a row sits due are skipped, not queued: AC3 asks for exactly that.
- `todoRun` copies `work` onto the record: a done row's `work` is never read.
- The board cannot delete ordinary rows and `drop` keeps it so; no confirm on Delete (question 7): a design call.
