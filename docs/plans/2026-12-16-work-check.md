# Work check watcher and ❓ on Work rows (story joshcough/roundhouse#170, to-do #934)

Josh (#1028, #1029, #1032): three waiters sat in Work for up to two days, each an `until grep -q ... <task>.output; do
sleep 5; done` on the output of a task that had been killed or had ended without that line. He wants a watcher over the
Work column that judges every row every 5-10 minutes, and a one-tap ❓ on any Work row instead of typing a message.

## Acceptance criteria (the done-test, word for word from the story)

- AC1: A Work check watcher (Settings > Watchers, on by default) checks every row in Now every 10 min and sends the main
  session one line per row that is stuck, naming the reason
- AC2: The row then says plainly what is wrong ("waits on a job that already ended") instead of only "no output since it
  started"
- AC3: The main session's brief says what to do with that line: stop the waiter if it is its own, or tell him whose it is
- AC4: Any Work row (agent or job) takes a ❓ reaction; it reaches the main session as a REACTION line naming the row, the
  same as a reaction on a chat note, and the row shows it was sent
- AC5: It works on the web board and in the app at phone width; a separate UI reviewer signs off
- AC6: The check finds: a dead process, a wait on something already ended, an agent that has not moved since the last check
- AC7: The check is plain code in the bridge (no AI) and sends nothing when every row is fine, so it costs no tokens unless
  a row is stuck

## What exists (read before building)

- `bridge/watchers.mjs` WATCHER_TABLE + `watcherScheduler`: each built-in watcher is a plain-Node `tools/<script> --once`;
  a `rows` watcher prints one `WATCHER-RESULT {rows:[{key,title,detail?}]}` line and the bridge's `onRows(id, label, rows,
  have)` (server.mjs) turns it into To-do rows. `have`/`out` is `{key: positive int}` kept in watchers-state.json.
  `tools/watcher-pass.mjs` `watcherMain` is the shared script shell (state dir from NR_HOOK_STATE).
- `bridge/agents.mjs`: the reconcile already ends rows whose writer is gone (lsof) or whose session is gone, flags
  `until [ -s <task>.output ]` loops as "Orphaned" (`orphanMark`, only that loop shape, only an EMPTY file), marks silent
  agents (`agentsStalls` → one `STALLED agent ...` line), and `agentShow` builds every row's `show.line` (the board only
  draws it). `stuckWhat` gives "no output since it started".
- Reactions: `POST /v1/inbox/react` stores a tapback on a note and adds a terminal row `kind: "reaction", react: {note,
  emoji}`; `tools/ear-core.mjs formatRows` prints `REACTION #n [app] ❓ on note #k: "..."`.
- The app's Work view is the same web board in a web view (app/App/Sources/BoardShell.swift): one board change covers
  both.

## Design

### 1. The check (pure): `bridge/workcheck.mjs`

`workCheck(box, facts, mem, now)` → `{rows: [{key: <row id>, title: <why>, detail}], mem}`. No I/O; every fact handed in.
Looks at every live row (`state` running or waiting) in `box.agents` and `box.young`, services and Monitors aside (quiet
by design), rows started less than 10 min ago aside (the reconcile's own grace). First reason that holds wins:

1. **Dead process** (AC6).
   - A job whose output file a writer was once seen holding (`task.held`) and that no process holds now (`facts.held(out)
     === false`): why `its process is gone`.
   - An agent or job whose Claude session's pid (`box.sessions[session].pid`) is not running (`facts.pidAlive(pid) ===
     false`): why `its Claude session has ended`.
   - Unknown (lsof or ps failed: `null`) never counts.
2. **Waits on something already ended** (AC6, the case he hit). A job whose command is a loop (`until` or `while`) that
   names a task output file (`/tasks/<id>.output`), where that file's job has ended: its row is finished (done, failed,
   stopped) at least 2 min ago, or no row is known and no process holds the file and it has not changed for 2 min. (A
   line written just before the end ends the loop within its sleep: 2 min rules out that race.) why: `waits on a job that
   already ended ("<its label>")`, or `waits on a job that already ended` with no row. The same loop on a `gh run watch`
   / `gh pr checks` is out of scope (the poll itself ends when the run does).
3. **Agent has not moved** (AC6). An agent row (not a job) whose last sign of life (`lifeOf`: its hook events, steps,
   progress, worktree commit, its own jobs' output and busy marks) is the same as at the last pass, and that last pass was
   at least 5 min ago. why: `has not moved since the last check (<n> min)`. An agent waiting on a permission prompt or a
   card is not counted (that is the user's move and already a STALLED line).

**Review (plan reviewer), fixes to the check. These replace the text above where they differ:**

- **Review R1: services and Monitors are judged by rule 2.** `taskFlags` (agents.mjs) marks every `type: "monitor"` row
  `task.service = true`, and the waiters he hit are Monitors: in the live agents.json, 7 of 14 `until ...` rows are
  `monitor`/service (Claude Code's own advice is "Monitor with an until-loop"). "Services and Monitors aside" would skip
  the very rows of AC6. Fix: only `task.system` rows are aside for rule 2; services and Monitors stay aside for nothing
  else that matters (rule 1 is the reconcile's, rule 3 is agents only). The watcher's lsof list includes their awaited
  files. Test: a `monitor` row with `service: true` whose command is the grep loop on a finished task's output is found.
- **Review R2: each reason has a code; "fresh" compares the code, never the words.** Rule 3's why carries `(<n> min)`,
  which changes every pass, so by "a row whose why changed is fresh" an idle agent would get a new WORK CHECK line every
  10 min (against Q1 and AC7). Result row `detail` gains `reason: "dead" | "ended-wait" | "idle"`; `a.check = {reason,
  why, since, at}`; fresh = new to `have` or the `reason` changed; `since` is kept while the reason is the same; the why
  text is refreshed each pass without a line. Test: two passes on the same idle agent → one line.
- **Review R3: rule 3 keeps a time per agent, not one `at` for the pass.** `mem.at` is overwritten by every pass, so
  with `everySec` set under 300 (the settings allow 120) or a Run now shortly before a pass, "the last pass was at least
  5 min ago" is never true and rule 3 never fires; and with one Run now it fires after only 5 quiet minutes. Fix:
  `mem.life = {<agent id>: {life, since}}` (`since` = the first pass that saw this `life`); rule 3 holds when the life is
  unchanged and `now - since >= 9 min` (one full default interval, whatever the cadence). why: `has not moved since the
  last check (<n> min)`, n from `life`.
- **Review R3b: one line per silent agent, not two.** Rule 3 reads the same `lifeOf` as `agentsStalls`' silent rule, 10
  min earlier, so every such agent would get WORK CHECK at about 10 min and `STALLED agent ... silent` at 20. Fix: rule 3
  skips a row that already carries `a.stall`; and the server's sweep drops from `st.fresh` a silent stall whose row has a
  fresh check mark with `reason: "idle"` (the mark is still stored; only the second line is not sent).
- **Review R4: rule 1 needs the same fact on two passes.** Rule 1's two cases are exactly what `agentsReconcile` already
  ends (`held === false && task.held` → "process gone"; session pid dead → "session closed") on its second 30 s pass,
  so the row is in Finished 30-60 s later. As written the watcher either never sees it or, about one time in ten, sends
  the main session a line for a row that ends itself seconds later. Fix: `mem.dead = {<id>: first seen}`; rule 1 holds
  only when the row was dead at an earlier pass too (first seen at least 2 min ago). It then names only what the
  reconcile did not end (lsof failing there, a row it skips), which is the case worth a line.
- **Review R5: rule 2 with no row.** "No row known, no process holds the file, unchanged for 2 min" is also true of a
  live job that prints nothing for 2 min and whose output Claude Code writes itself (never held: agents.mjs reconcile
  comment), when it has no row (a `taskIgnore`d task, a row refused by the per-minute cap, auto-agents off). Fix: with
  no row, ended = `box.jobsEnded` names the id, or not held and unchanged for `AGENT_STUCK_MS` (20 min). A finished row
  keeps the 2 min rule. The loop's own output file (the awaited id is the row's own) never counts.
- **Review R6: waits on a log file count too.** The live list has waiters of the same shape on a scratchpad log
  (`until grep -q '^exit=' <scratchpad>/rh-suite.log; do sleep 5; done`); if that run is killed they sit for days and
  rule 2 as written never names them. Fix: when the loop's test (`grep`, `[ -s ]`, `[ -f ]`, `test`) reads an absolute
  path that is not a task output: the file exists, no process holds it and it has not changed for `AGENT_STUCK_MS` →
  reason `ended-wait`, why `waits on a file nothing writes any more ("<file name>")`. A missing file or a path held in a
  shell variable is unknown and never counts.

`mem` (`<state>/work-check.json`, written by the script, mode 600): `{at, life: {<agent id>: <life ms>}}` for the live
agents of this pass only (bounded by the rows themselves).

`detail` (data for the line and the row): `{work: "agent"|"job", label, by}` where `by` is who started it: `you` (the main
session), `agent <id> "<label>"`, or `another session` (same rules as agentsView's `by` and `parent`).

**Review R7: `by` cannot come from `box.mainSession`.** `agentsLoad` does not keep `mainSession` or `taskIgnore` (the
file's keys are last, agents, young, spawns, made, archived, sessions, ownerEnded, jobsEnded, calls), so from a box read
off disk every top-level job reads "another session" and the main session would `--say` him about its own waiter
instead of stopping it (AC3). Fix: `by` is worked out in the server at apply time, not in the script: `workCheckApply(box,
rows, have, now, {mainSession: aiSession && aiSession.id})`. A row (or its parent agent) whose `session` is that id:
`you` / `your agent <id> "<label>"`; any other: `another session`. Test: a job of the registered AI session → "started
by you"; the same job with another session id → "another session".

### 2. The watcher: `tools/watch-work.mjs` + table entry

`{id: "work", label: "Work check", script: "watch-work.mjs", everySec: 600, timeoutSec: 120, rows: true, defaultOn: true,
lines: true}`. One pass: `agentsLoad(<state>/agents.json)`; one `ps -axo pid=,ppid=,time=,command=` and one `lsof -F pn`
over the live jobs' output files plus the awaited files (absolute paths only, argv only, 5 s timeouts, niced by the
scheduler); `workCheck`; write mem; print `WATCHER-RESULT` (the `detail` JSON-encoded in the row's detail field) and a
`WATCHER-SUMMARY` (`checked: "<n> rows in Now"`). Exit 1 when agents.json cannot be read. It never writes agents.json.

`lines: true` makes the server's `onRows` hand this watcher to `workCheckApply` instead of filing To-do rows.

**Review R8: the pieces around the table entry that are per watcher id (the plan's "draws the table entry itself" is
not so).**
- The board's Settings > Watchers is written per id: `board/src/Bridge/Types/Watcher.purs` (the settings decoder, one
  field per watcher), `board/src/Component/WatchersSettings.purs` (label, one-line hint, the `entry` list, the page:
  on/off and "every"). Without a `work` part in each, "Work check" is not listed and AC1 fails. Add them, and a board
  test that the list shows "Work check" on.
- `watcherAbout` (watchers.mjs) needs `case "work"`; its default says "A job outside the bridge that reports each of
  its passes here" on the watcher's card.
- `watcherCard` (server.mjs) reads `Object.values(e.rows)` as to-do ids: with `{<row id>: 1}` it lists to-do #1 as held
  open by this watcher whenever #1 is open. For a `lines` watcher `open` is `[]` (its failing row aside).
- `onRows` must answer `{out, actions: []}` (or the bare map). `finish` takes any other object as the map itself, so
  answering `{out, fresh, changed}` stores that as `rows`, `have` is lost on the next load, and every stuck row is
  fresh (a line) on every pass.

### 3. The bridge applies it: `workCheckApply(box, rows, have, now)` (pure, in workcheck.mjs) + server wiring

- For each result row whose agent row is still live: set `a.check = {why, since, at}` (`since` kept while the why is the
  same); a row that is new to `have` or whose why changed is **fresh**.
- Rows in `have` and not in the result (fixed, ended, gone): `delete a.check`.
- Answers `{out: {<id>: 1}, fresh: [{id, work, label, why, by}], changed}`. The server saves agents.json, then adds ONE
  terminal row per fresh entry, `kind: "workcheck"`, text from `workCheckLine`:
  `WORK CHECK job <id> "<label>": <why> (started by <by>)`. Nothing fresh → nothing added, so a pass where every row is
  fine (or nothing changed) costs no tokens (AC7). Same rule as STALLED: one line per stuck row per reason, not again
  every 10 min (the row keeps saying it on the board). Default chosen here (Questions, Q1).
- Turning the watcher off ticks its rows (`clearRows` → onRows with no rows → every mark cleared).
- `ear-core.mjs`: `ROW_KINDS.workcheck`, printed as its own text when it starts with `WORK CHECK `, else `BRIDGE ROW`
  (never his words). Never wakes the classic watcher (a notice, like STALLED).

### 4. The row says it (AC2)

- `agentShow`: a live row with a fresh mark (`a.check.at` within 25 min: two passes plus slack) shows
  `show("look", "stalled", "orange", "Stuck: <why>, {last}")`, `lastAt` served as `check.since`. Order: after finished,
  failed, cards, prompts, refused and Orphaned (that line is already plain and has Stop); before the job's generic
  `Stuck: no output since it started` and an agent's silent-stall line.
- `stuckWhat` answers the mark's why when fresh, so the To-do panel's worker line (`work.st "stuck"`) says it too.
- Served: `check: {why, since}` on the row (data for the board's tests and other clients).
- **Review R9: `agentStuck`, not only `stuckWhat`, and Seen.** The To-do worker line asks `agentStuck(a, now)`
  (todos.mjs `workCheck`) and `shown()` takes the line's `{last}` from it; it answers null for an agent with no
  `a.stall`, a job under 20 min, and every service or Monitor, so changing `stuckWhat` alone changes nothing there. Fix:
  `agentStuck` answers `{what: check.why, since: check.since}` first when the mark is fresh (before its service /
  Monitor return). And `agentCanSeen` offers Seen on any stalled job row: a tap must work, so a mark with
  `a.seenAt >= a.check.since` is not shown (the row goes back to its own line) until the reason changes; no new line.

### 5. ❓ on any Work row (AC4)

- Route `POST /v1/agents/<id>/react {emoji: "❓"}`: the board's own page or the app's board only (`boardish`), JSON only,
  `boardReactOk` rate gate, any listed row (Now or Finished, agent or job). Only ❓ (anything else 400). Stores
  `a.asked = {at}`; adds a terminal row `kind: "reaction", react: {agent: <id>, work: "agent"|"job", emoji: "❓"}`, text =
  the row's label (80 chars), app = the board's app. A second ❓ on the same row within 15 min answers 200 `{again: true}`
  and adds nothing.
- `ear-core.mjs`: `REACTION #n [app] ❓ on job <id>: "<label>"` (or `on agent <id>`), the same header as a note's.
- Served `asked: {at}` on the row. Board: the row's action bar (RowActions `agentBar` extras) gets a `❓` button (title
  "Ask Claude about this row", aria "Ask Claude about <kind> <label>"); while sending and for 15 min after `asked.at` it
  reads `❓ sent` and is disabled. A failed send shows the reason in the row (the same note line as Stop's).
- Brief: the REACTION line in docs/one-ai-brief.md and tools/term-watch.sh adds "or `on agent|job <id>`: explain that row".
- **Review R10: Finished rows past the hot list.** The route's rows come from `box.agents` (as `/wrong` does), but the
  Finished list also pages rows from the archive file (`agentsFinishedPage`), which are not in the box: their ❓ would
  answer 404 on a button the board shows. Fix: a row not in the box is looked up in the archive (`agentsArchiveRead`)
  for its label and kind; the REACTION row is added the same; nothing is stored (the board keeps its own "❓ sent" for
  that row until reload). 404 only when neither has it.

### 6. The brief (AC3)

docs/one-ai-brief.md (and the term-watch.sh comment block), one line:
`WORK CHECK job <id> "<label>": <why> (started by <by>)`: the Work check watcher. Started by you or your agent: stop the
waiter (TaskStop, or tell the agent) or fix it; else `--say` him whose it is. `--read` not needed.
**Review R11:** the line is `WORK CHECK job|agent <id> ...`, and "stop the waiter" is wrong for an `agent ... has not
moved` line: an agent inside one long foreground command (a test run may take 10 min, agents.mjs AGENT_HOOK_TICK_MS)
sends no hook event and reads the same. The brief's words for it: `agent`: look first (`/v1/agents`); stop or nudge it
only if it is truly stuck. `job`: as above. `by` reads `you`, `your agent <id>` or `another session` (R7).
Trim elsewhere in the brief so tests/token-overhead.test.mjs stays within budget (home total has ~70 tokens of room).

## Steps

1. (judgment) bridge/workcheck.mjs `workCheck`, `workCheckApply`, `workCheckLine`; exports from agents.mjs it needs
   (`sameRun`, `finished`, `lifeOf`, `taskOutputOf`). tests/work-check.test.mjs: each AC6 reason found, each one not
   found when fine (alive, writer held, row not ended, ended < 2 min ago, agent moved, first pass), nothing for services,
   Monitors and young rows; apply: fresh once, why change fresh again, cleared mark, nothing fresh → no line (AC7).
2. (mechanical) WATCHER_TABLE entry, `tools/watch-work.mjs`, server onRows branch, `ROW_KINDS.workcheck` + format.
   Tests: watchers-builtin style table/default-on test (Settings > Watchers lists "Work check", on, every 600 s); a bridge
   test that runs one real pass against a temp state dir with a fake agents.json (a sleeping waiter on a finished task's
   output) and sees one `WORK CHECK` terminal row, and none on a second pass.
3. (judgment) agentShow / stuckWhat / served `check` (AC2). Test: the row's `show.line` says
   `Stuck: waits on a job that already ended ("...")`.
4. (judgment) ❓: route, served `asked`, ear-core REACTION format, board button (Agent type `asked`, RowActions,
   MonadBridge `askRow`, Action, Board handler). Tests: route (403 non-board, 400 non-❓, 404, 200 + terminal row, repeat
   adds nothing), formatRows line, board test for the button and its sent state.
5. (mechanical) brief lines (docs/one-ai-brief.md, tools/term-watch.sh), trim to budget; changelog.d/work-check.md.
6. UI review (fresh Fable): throwaway bridge, made-up rows (one stuck waiter, one agent), Work at 390 and 1194 px,
   Default and Huge text, ❓ tapped; screenshots kept under the worktree's `docs/shots-work-check/` (not committed).

## Sweep list

bridge/watchers.mjs (table), bridge/workcheck.mjs (new), bridge/agents.mjs (show, stuckWhat, exports, served fields),
bridge/server.mjs (onRows branch, react route), tools/watch-work.mjs (new), tools/ear-core.mjs, tools/term-watch.sh,
docs/one-ai-brief.md, board (Agent type, RowActions, Action, Board, MonadBridge, CSS if needed). The app needs nothing
of its own (web board in a web view); Settings > Watchers draws the table entry itself. docs/setup.md or the watchers
doc: one line for the new watcher if it lists them.

**Review: added to the sweep** (R1-R11 above): board/src/Bridge/Types/Watcher.purs and
board/src/Component/WatchersSettings.purs (the watcher's own settings part), bridge/watchers.mjs `watcherAbout`,
bridge/server.mjs `watcherCard` and the stall sweep (R3b), bridge/agents.mjs `agentStuck` and the Seen rule (R9),
the archive lookup in the react route (R10). The half-built bridge/workcheck.mjs in this worktree follows the text
before the review (`judged` skips services and Monitors, `mem: {at, life}`, `startedBy` reads `box.mainSession`):
bring it in line with R1-R7.

## Questions (each with the default the builder uses)

- Q1: a stuck row's line once, or again every pass? Default: once per row per reason (like STALLED); the board keeps
  saying it; a new reason sends a new line.
- Q2: ❓ on Finished rows too? Default: yes ("any Work row").
- Q3: should ❓ toggle off like a note's tapback? Default: no; it is a one-shot ask, shown "❓ sent" for 15 min, then
  it can be sent again.
- Q4: Stop from the board for a "waits on a job that already ended" row (like Orphaned)? Default: not in this story
  (the main session stops it per AC3); a follow-up to-do if Josh wants it.
