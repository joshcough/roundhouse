# Compact the main Claude from the board (optional, needs tmux)

The board can tell the one Claude you talk to (the main session) to run `/compact`. You can press **Compact** in the
board's header, or turn on **Compact Claude when all work is finished** in Settings › Advanced.

Both need tmux. Claude Code has no documented way for another program to run `/compact` in a live session: no hook
output, no API, and Claude cannot run `/compact` itself. So the bridge types `/compact` and Return into the tmux pane
Claude runs in. **Without tmux nothing changes**: there is no button and no setting, and everything else works as before.

## Set it up

1. Install tmux: `brew install tmux`.
2. Start Claude through a Roundhouse launcher instead of plain `claude`:
   - `bin/agent-console` already does it: with tmux installed it runs Claude inside `tmux new-session -A -s
     roundhouse-<profile>`. Add `tmux = off` to a profile to turn this off, or `tmux = <name>` to name the session.
   - Or `bin/roundhouse-claude`, a drop-in for `claude` that takes the same arguments. Point your alias at it, for
     example in `~/.zshrc`:

     ```sh
     alias claude-home='CLAUDE_CONFIG_DIR=$HOME/.claude-home ~/src/roundhouse/bin/roundhouse-claude'
     ```

     The tmux session is named after the config folder (`~/.claude-home` becomes `claude-home`, `~/.claude` becomes
     `claude`). `ROUNDHOUSE_TMUX=off` runs Claude directly, and `ROUNDHOUSE_TMUX=<name>` names the session.
     `bin/roundhouse-claude --roundhouse-dry-run` prints what it would run.
3. Restart Claude that way once. The session-start hook tells the bridge which tmux pane Claude is in, and the
   **Compact** button then shows in the board's header, left of the Settings gear (in the browser and in the apps).

Without tmux, or when you are already inside tmux, the launchers run `claude` directly. Running the launcher again
(a new tab, or after closing one) attaches to the same session, so you get the same Claude back. Closing the terminal
tab does not stop Claude: it keeps running in tmux until you quit it.

## When it compacts

The button is greyed out, with the reason in the header's status words, unless all of these are true:

- Claude is between turns: its last hook was Stop, at least 10 seconds ago.
- No worker is running, waiting or queued. Background shell tasks do not count.
- No question or permission card is waiting for you.
- You are not at the terminal (the watcher's `ear.off` file is absent).
- Claude was not compacted in the last minute.

Before typing, the bridge checks the tmux pane again. The pane must still exist, it must still hold the registered
Claude process, and it must not be in copy mode. If anyone has typed in an attached tmux client in the last minute, it
sends nothing, so your half-typed words are never sent.

It also reads what the pane shows (to-dos #2064 and #2095). It types only when Claude's empty prompt is showing: not a
dialog, not your half-typed words. It presses Return only once the prompt holds exactly the command. Otherwise nothing is
sent and the board says why. The setting below and Clear go through the same check.

Only your own tap can press Compact
(`POST /v1/session/compact`): the Mac's board, or a paired app's board. A local program such as the CLI cannot.

## A note on what to keep (to-do #2064)

Compact opens a small box: "What should Claude keep? (optional)". What you write goes to Claude Code as
`/compact <your note>`; left empty, it is a plain `/compact`. A failed press keeps your note in the box, with the reason.

Your words are typed into Claude's terminal, so the bridge is careful with them:

- Line breaks, tabs and control characters become one space each run, so a note is always one line and never a second
  command. At most 500 characters; a longer note is refused with the count, never cut.
- Return is pressed only once the prompt holds exactly `/compact <your note>`.
- The bridge's log says how long a note was, not what it said.

`POST /v1/session/compact` takes `{"instructions": "..."}`, and so does a bridge chat's
`POST /v1/sessions/<key>/compact`, where the note is part of one `claude` argument. `GET /v1/status` says
`compact.noteMax`; a board that does not see it (an older bridge) compacts at once, without the box. The setting below
never sends a note.

## Clear and Restart (story #357)

With tmux, the header shows one **Claude** chip, left of the gear, instead of the Compact button. It opens a small
menu with Compact, Clear and Restart, each with a line saying what it does. An item that cannot act now is greyed and
says why. (An older bridge sends only `compact`, and the board then shows the plain Compact button.)

- **Clear** types `/clear` into Claude's pane: an empty conversation. It follows Compact's rules above.
- **Restart** quits Claude and starts it again in the same pane, folder and profile (`tmux respawn-pane -k`, which reruns
  the pane's own start command). It works mid-turn too, since a stuck turn is the usual reason to restart. It acts only
  on a pane a Roundhouse launcher started (the pane's start command is `exec env … claude …`). It refuses a launch with
  `--continue`, `--resume`, `-p` or a start prompt, because rerunning those would not start fresh. So the bridge never
  kills a shell or a Claude it did not start.

Both ask first, because both drop the conversation. Restart's question also says what stops with it: a turn in
progress, running workers, waiting cards. Only your own tap can confirm (`POST /v1/session/clear`,
`POST /v1/session/restart`, actor rule `session-reset`): on the Mac's own board, or on the board of a paired app or browser, as Compact. An
app that never paired is refused. An app from before this change shows the menu too, but refuses Clear and Restart until
it is updated; Compact works there.

Afterwards the new session registers from the same pane (SessionStart, source `clear` or `startup`). The bridge then
types one line asking it to start its chat watcher. If he typed in the last minute or the pane is in copy mode, it tries
again every 5 seconds. If nothing comes back within 2 minutes, the header says so: look at Claude's terminal. When
`ear.off` is set, no line is typed. Restart closes the old session's open cards. The wait lives in the bridge's memory
only, so a bridge restart in those 2 minutes loses it. While a Clear or Restart is in flight, nothing else types into the
pane (one lock with Compact and the auto-compact setting).

## The setting

**Compact Claude when all work is finished** (off by default; the `--compact-when-done` flag or
`BRIDGE_COMPACT_WHEN_DONE=1` also turn it on) checks every 30 seconds. It compacts once when a worker has finished since
the last compact, Claude has had a turn since then (it read the worker's report), and everything above has been quiet
for a minute. After that it waits for the next batch of work. It never compacts the same quiet session over and over.

The bridge finds tmux in Homebrew's folder, `/usr/local/bin` or on its PATH. `BRIDGE_TMUX=<path>` names it.
