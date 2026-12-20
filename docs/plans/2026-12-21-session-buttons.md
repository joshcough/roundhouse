# Clear and Restart beside Compact (story #357, to-do #1821)

## Is it possible? Yes, the same way Compact works

Compact (bridge/compact.mjs, docs/compact.md) works only when the main Claude runs inside tmux (bin/agent-console or
bin/roundhouse-claude start it there). SessionStart tells the bridge its pane; the board's button
(POST /v1/session/compact, his tap only) makes the bridge check the pane again (it exists, holds the registered Claude
pid, not in copy mode, nobody typed in the last minute) and type `/compact` + Return, only while Claude is idle.

- **Clear**: identical delivery, the text is `/clear`. Same idle rules as Compact.
- **Restart**: `tmux respawn-pane -k -t <pane>` kills the pane's process and reruns the pane's own start command in
  its own start folder. Tried on a throwaway tmux server (3.8a): the command, its `env` variables and the start folder
  all come back, pane id unchanged. The Roundhouse launchers start the pane with
  `exec env PATH=… CLAUDE_CONFIG_DIR=… claude <args>` (tools/tmux-launch.mjs), so the profile and folder are kept.
  Safety: Restart acts only when `#{pane_start_command}` is a Roundhouse launch (starts `exec env`, runs `claude`)
  and the pane holds the registered Claude pid. A pane where he started tmux by hand and typed `claude` in a shell
  is refused ("Claude was not started by a Roundhouse launcher"), so the bridge never kills a shell or a session it
  did not start. Restart does NOT need idle: a stuck turn is the main reason to restart. It is refused while a
  restart or clear is already in flight (last 60 s).

## After a Clear or Restart: wake the new session

A fresh session (after /clear, or a new process) gets the SessionStart brief but does nothing until a prompt arrives,
and its old watcher may be gone (always so after Restart), so chat messages would sit unread. The bridge remembers
`{kind, oldId, pane, at}`; when a new session id registers from the same pane within 2 minutes, it waits 3 s and types
one line into the pane (same pane checks, the new pid):
`Roundhouse: the board <cleared|restarted> this session. Do what your SessionStart note says (start the chat watcher if it says to), then wait for messages.`
If nothing registers in 2 minutes, the board's note says so ("Claude did not come back after Restart; look at its terminal").

## Bridge

- bridge/compact.mjs: `sendCompact` becomes `sendKeys({text})` (the pane checks shared; `sendCompact` stays as a
  wrapper). New `sendRestart({tmux, target, claudePid, run, ppidOf})`: pane exists, holds the Claude pid, start
  command is a Roundhouse launch (`isLauncherCommand`), then `respawn-pane -k`. Pure and unit tested with the fake runner.
- bridge/server.mjs: GET /v1/status `compact` stays as it is (old apps read it); new sibling `session`:
  `{clear: {ready, why}, restart: {ready, why}}`, same visibility (only inside tmux; restart's `ready` false with why
  when the start command is not a launcher, checked once per pane and cached).
  POST /v1/session/clear and POST /v1/session/restart, actor rule "person" like compact (his tap on the Mac's board or
  a paired app's). The board asks the confirm; the bridge does not need a second round trip.
- Clear and Restart set `aiSession.compactAt`-like stamps (`clearAt`, `restartAt`) so the buttons grey for a minute.

## Board (PureScript, Component/Board.purs + board.css)

- Clear and Restart are Secondary chips; each first tap opens a small confirm under the header (the `.fix-ask` pattern,
  style guide: a question naming what is lost, Secondary Cancel, Destructive answer):
  - Clear: "Clear Claude's conversation? It forgets this chat's context. To-dos, stories, workers and files stay."
    [Cancel] [Clear it]
  - Restart: "Restart Claude? It quits and starts again in the same folder and profile, with an empty context.
    N workers still running stop with it." [Cancel] [Restart it]
- Greyed (aria-disabled, dashed, the reason as tip and in the status words for 20 s on a press) exactly like Compact.
- Placement: three candidate layouts, shown to the UI reviewer as screenshots, which picks one:
  A. three chips in a row left of the gear: Compact, Clear, Restart;
  B. one "Claude" chip left of the gear opening a small menu: Compact / Clear / Restart, each with one line saying what it does;
  C. Compact stays a chip, a "More" chip beside it holds Clear and Restart.
  My default if the reviewer has no preference: B (one header slot, room for the words that explain each one).

## Tests (stub session only, never a real Claude)

- tests/compact.test.mjs (extend): sendKeys with `/clear`; sendRestart refuses a non-launcher command, a gone pane,
  a pane not holding the pid, and runs `respawn-pane -k -t %3` otherwise; throwaway bridge with the fake tmux:
  status `session`, POST clear only idle and only his tap, POST restart works mid-turn, the wake line is typed when a
  new id registers from the same pane, not when another pane registers.
- Board: the board test for the new buttons/confirm if one exists for compact; screenshots by Playwright against a
  throwaway bridge on a spare port with a stub session and the fake tmux.

## Not in this change

- Restart without tmux (would mean killing a process the bridge did not start: refused by design).
- Swift app changes (paused): the app shows the same web board, so it gets the buttons for free.

## Revised after the plan review (Fable, verdict "revise")

1. Restart refuses a launch whose own arguments would not start fresh: `-c`/`--continue`, `-r`/`--resume`, `-p`/`--print`
   or a start prompt (a positional word). Checked against the real `#{pane_start_command}` of the launcher's line on a
   throwaway tmux 3.8a server with a fake `claude`: tmux wraps it in `"…"`; `shellWords` reads the launcher's quoting.
2. One lock for everything that types (`sessionBusy`): Compact, Clear, Restart, the auto-compact tick and the wake
   line. Clear/Restart hold it until the wake line is typed or 2 minutes pass; they also stamp `compactAt`, so the
   auto-compact setting leaves the fresh session alone.
3. The wake line says what to do, not "do what your note says": "start the chat watcher now" (term-watch.sh's lock
   already takes over from a watcher left by another session id). ear.off set: no wake line.
4. The wake fires only for the same pane registering a new id with source `clear` (after Clear) or `startup` (after
   Restart).
5. A refused wake line (he typed, copy mode) is retried every 5 s until the 2 minutes end; then the status says
   "Claude did not come back; look at its terminal".
6. Restart mid-turn is allowed and the confirm says so ("Claude is in the middle of a turn", workers and cards that
   stop with it). On the restarted session's registration the old session's open cards close ("its session was
   restarted"); worker rows are left to the existing process reconcile.
7. New actor rule `session-reset` (Clear and Restart), both route lists in bridge/board.mjs. The pending wake is
   memory only: a bridge restart inside the 2 minutes loses it (docs/compact.md says so).
