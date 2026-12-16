# Rules shared by build-loop and review-loop

Support file for the `build-loop` and `review-loop` skills; not a skill of its own. Read it once at the start of either loop.

## The tools

- `LEDGER` means `node <roundhouse>/tools/loop-ledger.mjs --repo <your worktree> --kind <build or review>` (the
  loop you are running; a branch can hold one ledger of each). `<roundhouse>` is the Roundhouse
  checkout: the folder that holds the `tools/bridge.mjs` your brief's tick line names, else the path in
  `~/.claude/skills/_loop/.installed-from` (written by the installer). Use absolute paths.
- The ledger is the loop's memory. Never edit its JSON; every change goes through `LEDGER record ...`. A refusal
  (exit 1, `refused: ...` on stderr) means the event broke a rule: fix the event, never work around the tool.
- `STORIES` means `node <roundhouse>/tools/stories.mjs` (docs/stories.md).
- `node <roundhouse>/tools/repo-config.mjs <worktree>` shows the checks, base and defaults the loop will use.
  `LEDGER init` copies them into the ledger; list its `notes` in your report as defaults you took.

## Roles

- **You run the loop and decide nothing about the code.** You do not write code and you do not judge it. You start
  agents, pass them paths, record their answers in the ledger, and stop when the ledger says so.
- **Builder** (`rh-builder` agent): writes code and tests. A fresh one each round, so its context stays small. It gets
  the task file, the frozen criteria or findings it must address, and the ledger path; never your summary of a review.
- **Checker** (`rh-verifier` agent): reads and judges, never edits (its tool list has no edit tools). Each task is a
  separate start of the agent with a task name (`criteria`, `judge`, `find`, `triage`, `final`). Wrap every checker
  task in `LEDGER record checker-start --json '{"task":"<name>"}'` and `LEDGER record checker-end`; a checker that
  changed the tree has its result thrown away, and you say so in the report.
- Models: the builder takes the brief's model for its job (mechanical or judgment); the checker takes the strongest
  reviewer model in the brief. Run every agent in the foreground and wait for it.

## Commits and checks

- One commit per round. The builder commits; `LEDGER record round` then refuses a dirty tree, an unmoved HEAD and a
  rewritten history. No amend, no rebase, no force-push inside a loop.
- Checks run only through `LEDGER check --all` (it uses `tools/light.sh` and keeps each log). Run them at the base
  once (`--baseline`) before the first round, so a check that already failed is not blamed on this branch.
- The builder never deletes, skips or loosens a test or check to make it pass unless a criterion asks for exactly
  that. The checker treats it as a blocking finding.
- Formatting is the formatter's job (`format` in `.roundhouse.json`); it is never a finding.

## Stopping

- A finding or criterion reopened twice, or a dispute the checker rejected twice, stops the loop: `LEDGER report`
  then says `needs-decision` with a question and a default. Return that; do not start another round.
- At the round cap, stop and report what is left.
- Before you report done: `LEDGER record final` after the checker's final task, then `LEDGER gate` must exit 0. A
  commit after the gate fails it; run the final task again.
- Your JSON report's `proof` and `not_done` are `LEDGER report`'s, word for word. Its `status` maps: done -> done,
  needs-decision -> needs-decision (with its question and default), failed -> failed, in-progress -> not finished:
  keep going.

## A story in the brief

- `Story: <ref> AC1,AC3` in the brief (no ids = every live criterion): read them with `STORIES show <ref> --json`.
  They are this job's done-test, word for word; never edit, add or drop one (that is the user's: needs-decision). The
  story's other criteria are out of scope, not failures.
- Ticks: after the gate passes and the PR is open, `LEDGER story-ticks --pr <url>` ticks each met one with the
  ledger's evidence. That is the only way a loop ticks a story; what it lists as not ticked goes in `not_done`.
- The PR opens with `Part of <ref>`. After the ticks, when the brief says `Closes` and `STORIES check <ref>` exits 0,
  change the line to `Closes <ref>` (`gh pr edit`): the stories check on the PR (`STORIES pr-check`) then runs once,
  green. Still exit 1: keep `Part of` and name the open ids in `not_done`.
- The story, not the PR, is where the finished record lives: proof goes in ticks, and closing posts its summary.

## Worker mode

From a coordinator brief nobody is at your keyboard: never ask. Where the loop would ask the user, save the ledger,
return `needs-decision` with your default, and carry on from the ledger when you are resumed. Run by hand in a
terminal, ask the same question directly instead.

## Landing

The default landing step, once the gate passes and the branch is pushed with its PR open:

    <roundhouse>/tools/live.sh <repo> --try <branch> <head sha> --worktree <worktree> [--step <n>]
    <roundhouse>/tools/live.sh <repo> --build

`--try` runs the fast tier itself (the build and the tests for the changed files, never a simulator) and puts the
branch in `live` as "trying", so the user can try it at once. Then finish: the whole suite runs queued in the
background and GitHub's checks run as usual; either one failing drops the branch from `live` and files a to-do, and
the merger lands it once both pass. Never wait on them, and never run the whole suite yourself just to use
`--passed` instead. A brief whose own steps say how to record the branch in `live` wins over this; `--step` is the
brief's "GitHub's tests and merge" step when it has one. A `--try` the fast tier refuses is a failed check: fix it in
a new round, never by loosening a test.
