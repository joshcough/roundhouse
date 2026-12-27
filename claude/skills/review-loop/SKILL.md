---
name: review-loop
description: Independent review of a branch, then fix rounds until nothing blocking is open - one read-only checker agent finds problems on two axes (the task, the repo's own rules), a second one triages them, a fresh builder agent fixes or disputes, with the findings and the review gate kept on disk by tools/loop-ledger.mjs. Use when a coordinator brief says "Run: use the review-loop skill", after build-loop on the same branch, or to review a branch ("review X", --review-only). Not when the brief names a different skill.
---

Review method adapted from oh-my-claudecode (MIT; see THIRD-PARTY-NOTICES.md): its critic and code-reviewer agents and its review and verify skills.

# review-loop: find, triage, fix, gate

Read `~/.claude/skills/_loop/rules.md` first; it holds the tools, roles and stopping rules this skill relies on.
`LEDGER` below is the command defined there.

## Inputs

- Base: `--base <ref>`, else the change's target branch, else the repo's base (`.roundhouse.json`, else the default).
- `--from <sha>`: review only the commits after it (new work on an already reviewed branch).
- `--task <file>`: the task, so intent is judged against what was asked and not against the commit messages. After
  build-loop, its task file. With none, the intent axis says "no task given" and only standards are reviewed.
- `--review-only`: stop after triage and return the findings (for a branch that is not yours to change).

## Steps

1. Start: `LEDGER init [--base <ref>] [--from <sha>] [--task <file>]` (resumes an existing ledger: read
   `LEDGER status` and continue from the first unfinished step). Then `LEDGER check --all` at HEAD.
2. Find: start `rh-verifier` with task `find`, inside checker-start / checker-end. For a diff over ~400 changed
   lines, start one instance per axis (`intent`, then `standards`), each fresh. If `.roundhouse.json` lists
   `extra_finders` and one is installed, run it as one more finder; skip it with a line in the report when it is not.
   With a `Story:` line in the task, give the intent finder the `STORIES` command: it checks each named story
   criterion (`STORIES show <ref> --json`), and one the diff does not meet is a finding with
   `"story_ac":"<ref> AC2"` (the ledger makes it block unless refuted). Record every candidate as it is, with `found_by` naming the finder: `LEDGER record finding --json '{...}'`. A
   refused candidate (no file:line, no failure scenario) goes back to that finder once; if it still has none, drop it
   and count it in the report.
3. Triage: start a second, fresh `rh-verifier` with task `triage` and every candidate. Record each answer with
   `LEDGER record triage ...`. A refusal means the triage broke a rule (a downgrade with no mitigation, a protected
   category made lighter, a weak finding marked blocking): send that item back to the triage checker with the
   refusal text, once.
4. Review-only stop: with `--review-only`, stop here and report the blocking findings, notes and questions, each as one line with
   file:line, and for someone else's branch one draft comment per finding in `handoff`. Never post anything.
5. Fix rounds (at most 4, and notes get one round at most): a fresh `rh-builder` takes the open blocking findings,
   then the notes. Record its answers (`LEDGER record response ...`), then `LEDGER record round` and
   `LEDGER check --all`. Start `rh-verifier` task `rule`; record each ruling (`LEDGER record ruling ...`), and record
   and triage any new findings as in steps 2-3.
6. Final pass: `rh-verifier` task `final` over base..HEAD. Reopen what it names and go back to step 5; otherwise
   `LEDGER record final` and `LEDGER gate`. Any commit after this fails the gate.
7. Land: once the gate passes, push, open the PR, with a story `LEDGER story-ticks --pr <url>` (rules file, "A
   story in the brief"), then `live.sh --try` and `--build` (see "Landing" in the rules file). Skip it with `--review-only`, for someone else's branch, when the brief says "do not push", or when the
   status is not done.
8. Report: `LEDGER report` (`LEDGER` here carries `--kind review`; after build-loop, run `report` without `--kind`
   once to get both ledgers in one line) gives `proof`, `not_done`
   and the status; copy them into your JSON report, with the `--try` output (the fast tier) in `proof`. Then
   finish: never wait for GitHub, never run the whole suite.

## Stops

- **done**: no blocking finding open and the gate passes. Notes left open are listed in `not_done`; they never keep
  the loop going.
- **needs-decision**: a finding reopened twice, or a dispute rejected twice. Default: keep the code as it is and list
  the finding in `not_done`.
- **done with not_done**: the round cap.
- **review-only**: done after triage; the findings are the result.
