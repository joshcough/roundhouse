# Your own watchers

A watcher of your own is any command or script you choose, run by the bridge on a schedule. It can do something (move
tickets, tidy a folder) and it can add To do rows for you, the same way the built-in watchers do.

## Add one

On the Mac's own board: **Settings, Watchers, Add a watcher**. Give it

- a **name** ("Jira: unblocked to Ready"),
- the **command** to run (`node ~/bin/jira-ready.mjs`),
- how often to **run** it (1 minute to 24 hours), and
- when to **stop a run** that takes too long (10 seconds to 10 minutes; a stopped run shows as timed out).

It is saved in `<state>/watchers.json` under `"own"`, switched on, and run once at once so you can see how it went (a
changed command runs once at once too). Two watchers cannot have the same name. Its
page shows the last run (finished, failed or timed out, with the end of what it printed), **Run now**, **Edit**,
**Delete**, and **See every run** (each run's output, its rows and what it said). It also shows on the Work tab's
Watchers line, under "Your own".

The board in the phone or iPad app shows your watchers and can switch one on or off, nothing more: adding one or
changing its command is done on the Mac's own board (or by a program on the Mac), because the command runs as you.

## How it runs

- As you, on the Mac, in your home folder, at low priority, with the bridge's environment (`PATH` and the rest).
- **No shell.** The command is split into words the way a shell would (quotes and `\` work, a word starting `~/` starts
  at your home folder) and run as those words. Nothing is expanded. Pipes, `;`, `&&`, `>`, `<` and `$VARIABLES`
  outside quotes are refused when you save, so to use them put them in a script and run the script (or write
  `sh -c '...'` yourself). Inside quotes they are plain characters.
- One run at a time, in a lane of its own: a slow script never holds up the built-in watchers, and the bridge answers
  as usual while it runs. A run past its time limit is stopped (the whole process group: TERM, then KILL 5 s later).
- A run that exits with a code other than 0 has **failed**: its last line on stderr is the reason shown. Three failed
  runs in a row add one For You row ("The <name> watcher is failing"), which ticks itself on the next good run. A
  failing watcher waits longer between tries (twice, four times ... at most an hour).

## The rows protocol

The same one the built-in watchers use. Each run is one pass; the **last line** of its output says what is true now:

```
WATCHER-RESULT {"rows": [{"key": "DEMO-7", "title": "DEMO-7 is unblocked but cannot move", "detail": "https://jira.example.com/browse/DEMO-7"}], "note": "4 waiting; 2 moved; 1 needs you", "lines": ["DEMO-3 moved to Ready for development"]}
```

- `rows` (at most 20): each becomes a For You row. `key` (letters, digits and `._:@/-`, at most 100) is what makes it
  the same row next time: a row with a key it had is updated in place, and a row it no longer lists is **ticked**. So
  print every row that is still true on every run. `title` (one line) is required; `detail` is optional.
- `note`: one line shown on the watcher's row and page ("4 waiting; 2 moved").
- `lines`: what it did, kept with that run (See every run). They are never sent to Claude.
- A bare JSON object on the last line (`{"rows": [...]}`) counts too.
- No result line at all is fine for a script that only acts: the run counts as finished and its rows stay as they were.

Everything else it prints is kept with the run (the end of it, with secrets such as tokens taken out), so print what
helps you see what it did.

## Example: Jira issues that are no longer blocked → Ready for development

[`docs/examples/jira-ready.mjs`](examples/jira-ready.mjs) looks for issues waiting on other issues (by default
`project = DEMO AND status = Blocked`), and moves each one whose "is blocked by" issues are all done to "Ready for
development". What it moved is said on the run; an unblocked issue that Jira will not move (no such step from its
status) becomes a To do row for you, and that row ticks itself once a later run no longer finds it. Plain Node, no
packages.

Keep the Jira token out of the command (the command is shown on the board): put the settings in a small script of
your own, for example `~/bin/jira-ready.sh`:

```sh
#!/bin/sh
export JIRA_URL=https://jira.example.com JIRA_EMAIL=me@example.com
export JIRA_TOKEN="$(security find-generic-password -s jira-token -w)"   # from the macOS keychain
export JIRA_JQL='project = DEMO AND status = Blocked'
exec node ~/src/roundhouse/docs/examples/jira-ready.mjs
```

Then `chmod +x ~/bin/jira-ready.sh` and add a watcher with the command `~/bin/jira-ready.sh`, every 15 minutes, stopped
after 1 minute. Try it first with `DRY_RUN=1` in the script: it then says what it would move and moves nothing.

A run of it prints, for example:

```
DEMO-4: still waiting on DEMO-2
DEMO-7 moved to Ready for development (DEMO-5 done)
WATCHER-RESULT {"rows":[],"lines":["DEMO-7 moved to Ready for development (DEMO-5 done)"],"note":"2 waiting; 1 moved"}
```

## Over HTTP

For a script of yours that sets watchers up (the board does the same):

- `POST /v1/watchers/own` `{name, command, everySec?, timeoutSec?, on?}` adds one (on by default) and answers its `id`.
- `POST /v1/watchers/<id>` with any of `{name, command, everySec, timeoutSec, on}` changes it, `{delete: true}`
  deletes it (its rows tick), and `POST /v1/watchers/<id>/run` runs it now.

Only the Mac's own board or a program on the Mac may add one, change one or run one; the app's board may send `{on}`
alone.
