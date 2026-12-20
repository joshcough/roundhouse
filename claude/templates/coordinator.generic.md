# Coordinator config: <this machine>

Read by the `coordinator` skill from `~/.claude/coordinator.md`. Keep the `##` headings exactly; a missing heading falls back to the skill's defaults. Replace each example line; add as many lines as you need.

bridge_cli: node <absolute path>/roundhouse/tools/bridge.mjs

## Dispatch

This section is the switch for which skills workers run. The lines below use Roundhouse's dev skills (installed
unless the installer ran with `--no-dev-skills`); name your own skills instead and Roundhouse's are never run.

- new feature or change -> `build-loop`, then `review-loop` on the same branch
- bug report -> `build-loop` (first criterion: a failing test or a screenshot reproduces the bug)
- UI change -> the brief adds "Style guide: read <absolute path to your style guide> first and follow it." and the `UI review:` line (coordinator skill, section 2)
- review a branch or change -> `review-loop --review-only`, in a detached worktree; nothing is posted
- finished work ready to merge -> `<shipping skill or checklist>`

## Approvals

no-ask:
- code edits, tests and commits on a worker's own branch

ask-first:
- opening a pull request for review

always-ask:
- merging to the main branch, anything that touches production, deleting data

## Limits

- workers: 3
- simulators: 1
- pace by plan: off

## Locks

- integration-tests -> the test suite that binds a fixed port

## Models

- planner, plan reviewer, code reviewer -> Opus
- judgment builds -> Opus
- mechanical builds -> Sonnet

## Changes

Optional: only if you track merge requests / pull requests in the Changes panel (coordinator skill, section 4b). Delete this heading if you don't. On GitHub and GitLab the bridge fills the panel itself (board: Settings > Watchers > Changes); leave `poll:` empty unless you wrote a poll for another forge.

- poll: 
- one: Change
- many: Changes
- review: To review
- watch: 

## Repos

- example-service: ~/code/example-service - test `<targeted test command>` - push `<push command>`
