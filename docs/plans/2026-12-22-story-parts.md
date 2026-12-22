# A story's parts: sub-issues, one worker each, in order (story #460, AC7 and AC8)

Builds on docs/plans/2026-12-22-todo-job-parts.md (AC1-AC5: a to-do holds parts, each ticked by its PR's merge). Msg
#2056: write a story's parts as GitHub sub-issues, and have the coordinator run them one worker per part, in order, with
scripts doing the bookkeeping so no model turn is spent on it.

## AC7: `stories.mjs parts` (writing)

`STORIES parts <ref> --part "<title>"... [--todo <n>]`, one command, no model work:

1. Reads the story (it must be an open, trusted story) and its sub-issues (`GET repos/<r>/issues/<n>/sub_issues`).
2. Each `--part` title that is not already a sub-issue (same title, any case) becomes an issue in the story's repo
   (body: `Part <k> of #<n>` and the story's title; no `story` label: a part is not a story) and is added as a
   sub-issue (`POST repos/<r>/issues/<n>/sub_issues {sub_issue_id}`). GitHub refusing the link is said, not fatal:
   the issue's body still names the story. Running it again adds nothing twice. At most 12 parts (the to-do's cap).
3. The story's to-do: `--todo <n>`, else the story's notes line `To-do <n>`, else the to-do the bridge says is on the
   story (`GET /v1/stories`), else a new for-claude to-do (`--story <ref>`). Each sub-issue becomes a part of it
   (action `part` with `{title, issue}`), matched by issue, then by title; nothing is added twice.
4. Prints each part as `<k>. <owner/repo#m> <title>` and the to-do's number.

The to-do's part gains one field, `issue` (owner/repo#m), served with the part. A part's PR says `Closes #m`, so
merging it closes the sub-issue too (GitHub's own rule, no code).

`--bridge none`: the sub-issues are made and the to-do is skipped (said on stderr).

## AC8: running the parts (doing)

- Brief line `Part: <n>` (beside `To-do: #<row>`): the hook passes it with the spawn; the agent row keeps it
  (`todoPart`, never served) and the start puts the worker on part n (if it is open and has no other worker), not on
  the first open one; if part n is done, parked or taken, on no part (never another one, whose merge would tick it
  unbuilt). No line: the first open part, as before.
- When a part ticks (its merge, by the settle) and the row still has an open part with no worker and not parked, the
  row is ready again: the settle answers it in `ready`, and the server's TODO READY line reads
  `TODO READY #<row> [for-claude] <title> · part <n> of <N>: <part title>`. No model turn tracks parts.
- Coordinator skill: a story with parts runs one worker per part, in order; the brief has `To-do: #<row>` and
  `Part: <n>`, PR body `Closes #<sub-issue>` and `Part of <story>`; on the row's TODO READY, spawn the next part.
- build-loop skill: a `Part: n` brief builds only that part.

## Tests

- tests/stories-parts.test.mjs: the command against the fake gh (sub_issues added to it) and a fake bridge (an http
  server in the test): makes the issues and links, is idempotent, finds the to-do each way, adds the parts with
  their issue.
- tests/todo-job-parts.test.mjs: `Part: n` assigns that part; a merge that leaves an open part answers the row in
  `ready`; `issue` is stored and served.
- tests/coordinator-job-parts.test.mjs: the skill lines name `Part: <n>` and `STORIES parts`.
- brief parsing: `briefPart`.
