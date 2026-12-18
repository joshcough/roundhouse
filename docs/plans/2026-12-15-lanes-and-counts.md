# To-do lanes that follow whose move it is, and Work counts that mean something

Status: plan only, nothing built. To-dos #709 (msgs #845-#846) and #724 (msgs #865-#866). 2026-12-15.

## Summary

1. A to-do sits in the lane of whoever has the next move. A step can be marked as the user's; while it is the open
   step the row is in his lane, and his tick or answer sends it back to Claude's.
2. The bridge refuses a Claude row with a step that says "ask the user". It must be his step, or a question asked now.
3. A row in Claude's lane with no worker, no wait and no date is flagged **Idle** after 4 h (high), 24 h (normal) or
   3 days (low): orange on the board, and a line to the coordinator. After 7 days idle the bridge itself puts it in
   front of the user: one row, "Still want these?".
4. The tabs are renamed so the two lanes cannot be confused: **Needs you** and **Claude's work**, each with a caption.
5. Work tab: the headline counts agents only: "Now · 4 agents · 1 needs you". Jobs an agent started are not counted
   (they sit under their agent). "Finished" loses its number.
6. The pills become filters ("Show:"). Services and Watchers show a health dot, and a number only when something is
   wrong.
7. Today's rows: #450 and #446 move to his lane; 8 more would show Idle or get a real wait (list below).

## Part 1: lanes

### What is wrong today

A row's lane is its `kind`, fixed when it is made (`todoTab` in `bridge/todos.mjs`). #450 ("Install the note model")
was `for-claude` with step 1 "Ask the user if he uses the note model here". Nothing made anyone ask, nothing aged, so
it sat for days. Waits written in prose ("once the open PRs land", #645) are invisible to the bridge in the same way.

### Model

Stored, per step, beside the existing `tell` / `input` in `stepState[i]`:

- `who: "user" | "claude"` (absent: the row's kind decides, so every stored row reads as before).
- `options: ["Yes", "No"]` (optional, 2 to 4, on a `who: "user"` step): a pick ticks the step with that value, exactly
  like today's input step. A user step is always a tell step: his tick, value or pick is sent to Claude
  (`[re to-do #450 step 1/2 "..."] ticked: Yes`, the line that exists today).

Stored on the row: `turnAt` (ms: when the move last changed hands or the row last became ready) and
`moves: [{to, at, by, step?}]` (the last 20; shown in the row's detail as "You -> Claude, Dec 15 09:12").

Derived in one place (`todoTurn(t)`), never stored:

- `turn = "you"` when the first unticked step has `who: "user"`, or the row has no step owners and is `for-you`.
- `turn = "claude"` when the first unticked step has `who: "claude"`, or no owners and the kind is `for-claude`.
- `open` (Later) rows keep their tab.

`todoTab` uses `turn` instead of `kind`. Clients already draw the served `tab` and keep no rule of their own, so the
board and the app follow with no logic change. The badge count, the "Your turn" push (`pushedAt`, cleared when the turn
leaves him so the next hand-over pushes again) and `TODO READY` (fired when the turn comes back to Claude) all read
`turn`.

`kind` stays as the row's home: who owns the outcome. A `for-you` row can carry a Claude step the same way ("Claude
uploads the build", then "you submit it"), which replaces today's two rows chained with waits-on.

Served on open rows (`GET /v1/todos`): `turn`, `turnAt`, `yourStep {n, of, text, input?, options?}` when it is his
move on a Claude row, `idle {since, why}` (below), and `counts.idle`.

### Handing a row over

- At add: steps accept `{text, who, options?}` on `POST /v1/todos`. CLI: two new flags on the add command, written
  here without dashes because they do not exist yet: `step-you "<text>"` (optionally followed by the existing
  step-input flag or a new `step-options "Yes|No"`) and `step-claude "<text>"`.
- Later: a new this-Mac-only action `pass` on `POST /v1/todos/<id>/action`:
  `{action: "pass", to: "user", step: "<what he must do or answer>", options?}` inserts a user step before the first
  unticked step. CLI: a new command, `todo-pass <row> "<text>"` with the same options flag.
- Back to Claude: his tick, value or pick (existing `step` action). From the board he can also return a row that is
  not his: `{action: "pass", to: "claude", text?}`, the button **Back to Claude** with an optional one-line reason,
  which reaches Claude as a `[re to-do #n]` line. Allowed on rows whose home kind is `for-claude`.
- A reply on the row does not tick anything (the rule PR #101 fixed stays): Claude reads it and ticks the step with
  the existing `--todo-step`.

### Idle: the "stuck in Claude's lane" rule

Called idle, not stuck: "stuck" already means a worker with no sign of life (`work.st: "stuck"`).

A row is **accounted for** when one of these holds, all facts the bridge already has:

- a live worker is on it (`todoStarted`);
- it waits on something (`todoWaits` not empty: another row, an agent, a change, a not-before time);
- it is his move (`turn = "you"`), done, or in Later.

Any other open row with `turn = "claude"` is idle once `now - turnAt` passes `TODO_IDLE_MS`: high 4 h, normal 24 h,
low 72 h. Two sharper cases are idle after 15 minutes: a row whose worker reported needs-decision (`work.st:
"decision"`) with no open question linked to it, and one whose worker reported blocked or failed.

Only these clear it: a worker starts on the row, a wait or a not-before date is added, it is passed to him, it is
ticked or deleted. There is no "snooze" without a date. Later is not a hiding place either: a CLI add or move to
`open` needs a not-before date, and when it passes the row is Claude's move again.

What the flag does, all from the settle loop that runs each minute (`todosSettle`):

- Board: an orange chip on the row, "Idle 5 d · no worker, no wait", the row sorted to the top of Claude's tab under
  an **Idle** header, and the tab reads "Claude's work 14 · 3 idle".
- Coordinator: a terminal row of a new kind `todoidle`, printed by the watcher like `QUEUE READY` is:
  `TODO IDLE: #450 Install the note model (5 d, low); #645 Refresh the README (2 d). Start it, pass it, date it or drop it.`
  One line per day at most, plus once in the hook's session-start brief. The reminder that `--say` and `--done`
  already print marks idle rows first.
- The backstop, so "indefinitely" cannot happen even if Claude ignores the line: a row idle for 7 days goes into one
  bridge-made `for-you` row, "Still want these? 3 rows have sat with Claude over a week", listing each with three
  buttons: **Do it now** (high priority, `TODO READY`), **Not before...** (a date), **Drop** (deletes it). One such
  row at a time; new rows join it.

### Enforced at the door (bridge), not by memory

In `todosAdd`, and in the `pass` and step paths, with a 400 that names the fix:

1. A step with no `who: "user"` whose text asks the user is refused: it starts with ask, check with, confirm with,
   wait for, or "get ... from", followed by the user's name (`USER_NAME`, `ROUNDHOUSE_USER_NAME`), "the user", "him"
   or "you"; or it starts "only when/after/if <the user> says". Any step, not only the first. The same test on a
   `for-claude` title. Message: `step 1 asks the user: make it his step (step-you "<the question>") or ask now
   (--ask)`.
2. A `for-claude` or `open` row whose why or steps name a wait in prose ("once #708 lands", "after PR #96 merges",
   "tomorrow") without a matching `--waits-on` or `--not-before` is refused the same way. Narrow patterns only: a row
   number or a change reference after once / after / when / until.
3. `--ask` gains `--todo <row>`: the question row is linked and the asked row waits on it, so "waiting on your answer"
   is a wait the bridge can see (and the 15-minute needs-decision case clears).

The coordinator skill's lines on to-dos shrink to: "his step: step-you; the bridge refuses the rest". Contract tests
in `tests/todos.test.mjs` hold the refusals, the turn of every kind and step mix, and the idle clock.

### Board and app text

- Tabs: **Needs you 3** · **Claude's work 14 · 3 idle** · **Later** · **Catch up 2** · **Done** (today: For you, For
  Claude, Open). The panel opens on Needs you.
- Caption under the tab: "Only you can do these. Claude is waiting." / "Claude does these. Nothing here needs you."
- A Claude row in his lane: tag **Your step 1 of 2**, the step as the headline ("Do you use the note model on this
  Mac? About 3 GB."), option buttons or the input field, and under it "Then Claude: run the installer, prove one take".
- Claude's tab groups: **Idle**, **Working**, **Ready**, **Waiting** (each waiting row says on what: "on you: #712",
  "on PR #90", "until Dec 17").
- Every row carries a small owner mark (green "You", blue "Claude") on every tab, Done and Catch up included.

### Today's rows (the build's one-time pass at bridge startup; it prints a dry run first)

Steps that match the door rule get `who: "user"`, so the row changes lane:

- #450: step 1 becomes his, with options Yes / No. In his lane as "Your step 1 of 2".
- #446: "Only when the user says: hand the cutover plan to the work side" becomes his step; its not-before Dec 21 stays.

Already accounted for, no change: #724, #709, #710, #686, #694 (workers); #656 (waits on a change); #726, #659, #252
(dated); every `for-you` and question row.

Would show Idle today (no worker, no wait, no date). The coordinator settles each when the line arrives; nothing is
changed by the migration: #723, #721, #720, #716, #705, #702, and #645 and #713, whose waits are written in prose
("once the open PRs and the store work land", "after the add-ons loader lands") and need a real wait or a date.

`turnAt` starts as the row's `readyAt` or `created`, so the ages are honest from the first minute. The 7-day backstop
row is held for 48 h after the build goes live, so the first day is not a flood.

## Part 2: Work tab counts

### What is wrong today

"Now 20" is every unfinished row: 4 agents + 13 jobs + 3 services. Most of the 13 jobs are test runs those 4 agents
started, already drawn under their agent. So the biggest number on the tab is mostly the agents' own plumbing, and it
changes when nothing he cares about did. "Finished 1627" is every job ever. The pills on the right repeat the parts
with more numbers, and they look like stats when they are filters.

### What each number means

- **Now · 4 agents**: top-level workers that are live (running, waiting or paused; no parent agent). This is the same
  count the worker limit and `QUEUE READY` use (`queueLiveWorkers`), so the board and the queue can never disagree.
  Helpers an agent started and jobs an agent started are not counted; they are drawn under it, and its row says
  "3 jobs running".
- **· 1 needs you**: rows of any kind in Needs a look (an open card, a permission prompt, a refusal). Orange; absent
  at 0. This is the part his eye should land on.
- **· 2 queued**: agents not started yet. Absent at 0.
- Nothing live: "Now · idle".
- **Finished**: no number on the tab. Inside it, one line: "12 agents today · 1,627 rows in all".
- Pills, after the word "Show:" (they stay toggles, same saved setting):
  - **Agents**: no number (it is the headline).
  - **Jobs 2**: only jobs with no live agent above them (launchd jobs, the coordinator's own). No number at 0.
  - **Services**: green dot when all are up. "Services 1 down" with a red dot otherwise.
  - **Watchers**: green dot; "Watchers 1 failing" (red) or "1 late" (amber), the dot that exists today.

### Mock

Today:

    WORK
    [ Now 20 ] [ Finished 1627 ]              [Agents 4] [Jobs 13] [Services 3] [Watchers 9]

After, a normal moment:

    WORK
    [ Now · 4 agents ] [ Finished ]            Show: [Agents] [Jobs 2] [Services ●] [Watchers ●]

After, when something needs him and a watcher is failing:

    WORK
    [ Now · 4 agents · 1 needs you ] [ Finished ]   Show: [Agents] [Jobs 2] [Services ●] [Watchers 1 failing ●]

Phone width: the pills wrap to a second line; the headline never truncates before "needs you".

### Where the numbers come from

The bridge, not each client: `agentsCounts` (served as `counts` on `GET /v1/agents`) gains
`now: {agents, queued, needsYou, jobsOwn, jobsUnder, services, servicesDown}`. The board (`AgentsPanel.purs`, the
"Now" button and `kindChip`) and the app print them; an older bridge without `counts.now` keeps today's text. A
contract fixture pins the shape for both. The Finished line uses the existing `counts.finished` plus a new
`finishedToday`.

## Build order

1. Counts (small, no stored data): bridge counts, board, app, screenshots at phone and tablet widths.
2. Lanes model: `who` / `options` on steps, `todoTurn`, `turnAt`, `moves`, the `pass` action and CLI, tab names and
   captions, the one-time pass over today's rows.
3. The door rules and the link from `--ask` to a row.
4. Idle: the flag, the board group, the `TODO IDLE` line, then the 7-day backstop row.

Each is its own PR with tests; 2 to 4 need the user's OK on this plan first.

## Open choices (defaults taken unless he says otherwise)

- Idle times 4 h / 24 h / 3 d and the 7-day backstop.
- Tab names "Needs you" and "Claude's work".
- "Finished" with no number.
