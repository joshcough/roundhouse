# Coordinator config: <this machine>

Read by the `coordinator` skill from `~/.claude/coordinator.md`. Keep the `##` headings exactly; a missing heading falls back to the skill's defaults. Replace each example line; add as many lines as you need.

bridge_cli: node <absolute path>/roundhouse/tools/bridge.mjs

## Dispatch

- new feature or change across several files -> `<planning skill or checklist>`
- bug report -> `<bug-fix skill or checklist>`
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
