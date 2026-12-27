---
name: build-loop
description: Build a task in checked rounds - fix the acceptance criteria first, then a fresh builder agent writes one commit per round and a separate read-only checker agent judges each round from the diff and the check logs, with the record kept on disk by tools/loop-ledger.mjs, until every criterion is met. Use when a coordinator brief says "Run: use the build-loop skill", or for a feature, a change or a bug fix in a repo whose machine runs Roundhouse's dev skills. Not for reviewing someone else's branch (review-loop), and not when the brief names a different skill.
---

# build-loop: criteria first, then checked rounds

Read `~/.claude/skills/_loop/rules.md` first; it holds the tools, roles and stopping rules this skill relies on.
`LEDGER` below is the command defined there.

## Inputs

- The task: the brief's Goal and the detail of its `To-do: #n` rows, or a file, or an issue the user linked.
- A `Story:` line: its criteria (see "A story in the brief" in the rules file).
- A `Part: <n>` line: build only that part of the to-do (its title and sub-issue); the PR says `Closes #<sub-issue>`.
- `--max-rounds <n>` from the brief, else `max_rounds` in `.roundhouse.json`, else 8.
- For a bug: the first criterion is always "the bug is reproduced by a test that fails before the fix" (or, where no
  test can show it, by hand with a screenshot or log as the artifact).

## Steps

1. Quote the task: write it word for word to a scratch file, then `LEDGER init --task <that file>` (`LEDGER` here
   carries `--kind build`). The ledger keeps its own copy (`task` in `LEDGER status`); give agents that copy. A
   ledger that already exists is resumed: read `LEDGER status` and continue from the first step it has not finished.
2. Draft the criteria: one behaviour each, each judged one way (`diff`, `check:<name>` or `by-hand`). Record each with
   `LEDGER record criterion --json '{"text":"...","judged_by":"check:unit"}'`. Each story criterion the brief names
   comes first, its text word for word, with `"story_ac":"<ref> AC2"`. Note constraints (what must not
   change) in the task file under the quote.
3. Have them checked: start `rh-verifier` with task `criteria` (inside checker-start / checker-end). Fix vague or
   beyond-the-task criteria yourself and add missing ones, except a story criterion: one the checker calls vague is
   a needs-decision, never rewritten. If a `missing` or `conflict` comment is left that you
   cannot settle from the task alone, or the repo sets `"criteria": "ask"`, return `needs-decision` "confirm the
   criteria" with your draft as the default. Otherwise `LEDGER record freeze`.
4. Baseline: `LEDGER check --all --baseline`. If the base does not build and no criterion fixes that, return
   `blocked` with the log path.
5. Rounds: repeat until `LEDGER report` says done, needs-decision or the cap:
   a. Start a fresh `rh-builder` with the task file, the criteria not yet met (repairs first), the worktree and
      `LEDGER`. It makes one commit.
   b. `LEDGER record round`, then `LEDGER check --all`.
   c. Start `rh-verifier` with task `judge` (checker-start / checker-end around it). Record each verdict
      (`LEDGER record verdict ...`) and each finding (`LEDGER record finding ...`), then triage those findings with a
      second `rh-verifier` start, task `triage`, and record each (`LEDGER record triage ...`).
   d. Record the builder's answers to findings (`LEDGER record response ...`). A `blocked` or `disputed` criterion is
      a needs-decision: return it with your default.
6. Final pass: `rh-verifier` task `final` over base..HEAD. Reopen what it names (`verdict` not-met, `ruling`
   reopened) and go back to step 5; otherwise `LEDGER record final`, then `LEDGER gate`.
7. Land: once the gate passes, push, open the PR, with a story `LEDGER story-ticks --pr <url>` (rules file, "A
   story in the brief"), then `live.sh --try` and `--build` (see "Landing" in the rules file). Skip it when
   review-loop runs next on this branch (it lands), when the brief says "do not push", or when the status is not done.
8. Report: `LEDGER report` gives `proof`, `not_done` and the status. Copy them into your JSON report, add the
   `--try` output (the fast tier) to `proof`, and list the defaults you took (the ledger's config notes, criteria you
   decided without the user). Then finish: never wait for GitHub, never run the whole suite.

After build-loop the brief usually runs `review-loop` on the same branch; that loop then lands the branch.

## Stops

- **done**: every criterion met (by-hand ones with an artifact, or listed as not proved), no blocking finding open,
  the gate passes.
- **done with not_done**: the round cap with some criteria met; **failed**: the cap with none met.
- **needs-decision**: an item reopened twice, a dispute that will not settle, a blocked builder, or criteria only the
  user can settle. Always with a default.
- **blocked**: the base does not build and no criterion is about fixing it; a tool or service the checks need is
  missing.
