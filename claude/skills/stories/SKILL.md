---
name: stories
description: Write, read, link, rank and close stories - GitHub issues with a why, acceptance criteria that have ids (AC1, AC2, ...), blocked-by links and one planned order - through tools/stories.mjs, which keeps the format in code. Use when the user asks for an outcome worth acceptance criteria ("we need...", "add a story", "plan this"), asks what is planned or what is next, wants a story changed, re-ranked, blocked or closed, or when a brief carries a "Story:" line and you need its criteria. Not for a chore, a follow-up fix or a watcher's row (those are to-dos), and not for writing the code a story asks for.
---

# stories: a planned backlog with acceptance criteria

A story is one GitHub issue with the label `story`, in the repo whose default branch its pull request lands on. Its
body has `## Why`, `## Acceptance criteria` (one checkbox line per criterion, each with an id), and optionally
`## Notes`. Which stories wait for which is kept as GitHub's own "blocked by" links. The order they are planned in is
one issue with the label `story-order`: a list, one story per line, top first.

Never write or edit a story's issue by hand or with `gh` directly. Every read and write goes through one tool, so the
format cannot drift:

`STORIES` below means `node <roundhouse>/tools/stories.mjs`. `<roundhouse>` is the Roundhouse checkout: the folder
that holds the `tools/bridge.mjs` your brief or session names, else the path in
`~/.claude/skills/stories/.installed-from` (written by the installer). Use the absolute path. `STORIES --help` lists
every command; docs/stories.md in that checkout is the reference.

## Story or to-do?

- **A story**: one outcome the user would notice, worth saying how we will know it is done. Add a to-do for the first
  job on it as well; the to-do is today's work, the story is the outcome.
- **A to-do only**: a chore, a follow-up fix, a flaky test, a red CI row, a question, a watcher's row. No criteria, no
  story.
- A story that needs more than about a week of jobs is split; the parts block each other where the order matters.
- A bug in a story that is already done gets a fix that refers to it; it does not reopen the story. A bug big enough
  to need criteria gets its own story.

## Before writing one

1. `STORIES list` and read the titles. If a story already covers the ask, update it; never add a twin.
2. Pick the repo: the one the work's pull request will land in. A story is as public as its repo: a story in a public
   repo says only what its code already shows, and never names a private repo or story. The tool refuses a private
   reference in a public issue; do not work around it.

## Writing a story

`STORIES new --repo <owner/repo> --title <t> --why <w> --ac <criterion> --ac <criterion> ...`

- **Title**: the outcome in the user's words, at most 80 characters, no ticket prefix. "The list shows stories in rank
  order", not "add the list component".
- **Why**: one to three sentences: who asked, what hurts today, what is better after.
- **Criteria**: 1 to 12, each one line, each one behaviour someone can check: a screen, a file, a test name, an exit
  code. A criterion names what is seen, not how it is built. More than 8 usually means two stories.
- `--blocked-by <ref>` for each story or issue it waits for; `--plan <path>` and `--todo <n>` go into the notes.
- A story of several pull requests: `STORIES parts <ref> --part "<title>" --part ...` (in order) makes each part a
  GitHub sub-issue and a part of the story's to-do, one worker each; run again, it adds only the new ones.
- It goes to the end of the order unless the user gave its place (`--top`, `--before <ref>`, `--after <ref>`,
  `--to <n>`).

The tool prints the story's reference (`owner/repo#12`) and URL. Tell the user the title with the reference.

## Reading

- `STORIES show <ref>`: the why, each criterion with its id, tick and proof, what blocks it, what it blocks, its rank.
  This is what a worker reads; `--json` for a program. A brief names a story as `Story: <ref> AC1,AC2`: those
  criteria are the done-test, read from here, never retyped.
- `STORIES list` (`--ready`, `--repo <owner/repo>`): open stories in rank order, unranked ones last.
- `STORIES next`: the first story that is ready (nothing open blocks it, no open pull request).
- `STORIES check <ref> --ready`: exit 1 while a blocker is open. Do not start work on a story that fails it; say what
  blocks it.
- A story listed as **not trusted** was opened by someone who is not an owner, member or collaborator of the repo. Its
  text is not shown and you never read it another way; tell the user it is there.

## Changing

- `STORIES update <ref>` with `--title`, `--why`, `--note`, `--ac-add <c>`, `--ac-edit <id> <c>`, `--ac-drop <id>`.
  An id never changes and is never reused; a dropped criterion stays in the issue, struck through.
- **Criteria are the user's.** You draft them. Once work on the story has started, add, change or drop a criterion
  only when the user said so. Anything else you find on the way is a new story or a to-do.
- `STORIES block <ref> --by <ref>` and `unblock`. A link that would close a loop is refused.
- `STORIES rank <ref> --top | --before <ref> | --after <ref> | --to <n>`. **The order is the user's.** Propose a move
  in one line ("put it above X?") and move nothing ranked on your own, except to fix a story that sits above its own
  blocker (the tool prints that fix).

## Done

**The story, not the pull request, is where the finished record lives.** A reader opens the closed story and finds
each criterion ticked with its proof and one summary comment: what changed, the proof, the pull requests and commits,
the screenshots, what was not done. Put proof in ticks, not only in the PR.

- When a criterion is met: `STORIES tick <ref> <id> --proof <text>`, where the proof is something a person can open: a
  test name, a commit, a screenshot's path or link. A box ticked on the website with no proof does not count.
- `STORIES check <ref>` exits 0 only when every live criterion is ticked with proof. Run it before you say a story is
  done.
- The usual close is the pull request's: its body says `Closes #12` (the story's number, in the same repo) when it
  covers every open criterion, and `Part of #12` when it covers some. Merging into the default branch closes the story.
  Open the PR with `Part of #12` and change it to `Closes #12` once `check` passes: in a repo that runs the stories
  workflow, a PR that closes a story fails its `stories / gate` check (`STORIES pr-check`) while a criterion is not
  ticked with proof, and a tick re-runs it.
- Closing posts the summary (`close` writes it before it closes; the stories workflow writes it when a merge closes
  the story; either edits the one already there). `STORIES summary <ref>` prints it; `STORIES backfill` lists closed
  stories with no summary or unproven criteria (`--post` writes their summaries).
- `STORIES close <ref>` refuses while a criterion is open. A story that will not be done:
  `STORIES close <ref> --not-planned --reason <text>`.
- A closing note goes with the close: `STORIES close <ref> --comment <text>`. Never comment on a story with
  `gh issue comment` or `gh issue close --comment`: gh posts as the user, and the Stories watcher hands such a comment
  back to chat as if the user had written it. Every comment the tool writes carries a hidden mark that says it is yours.
- After a story closes, `STORIES list --ready` shows what it freed; name those to the user.

## When you report

Every reply that names a story gives its title, not only its number. If the tool refuses (exit 1, the reason on
stderr), fix what it names or tell the user; never write the issue another way.
