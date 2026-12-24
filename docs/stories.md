# Stories: a planned backlog with acceptance criteria

A to-do is today's job. A **story** is one outcome someone would notice, with how we will know it is done: a why,
acceptance criteria, what it waits for, and its place in one planned order. Stories live in GitHub Issues, so a pull
request that says `Closes #12` closes the story when it merges.

One command line writes and reads them, so the format is kept by code and not by remembering a template:

```
node tools/stories.mjs <command> [arguments] [flags]
```

The `stories` skill (`claude/skills/stories/SKILL.md`, installed with the coordinator skill) tells Claude when an ask
is a story and when it is a to-do, and how to write a good one. The design is in
[plans/2026-12-16-stories.md](plans/2026-12-16-stories.md).

## What a story is

One issue with the label `story`, in the repo whose default branch its pull request lands on.

- **Title**: the outcome in the user's words, at most 80 characters, no ticket prefix.
- **Body**: these headings, in this order.

```markdown
## Why
One to three sentences: who asked, what hurts today, what is better after.

## Acceptance criteria
- [ ] AC1: One behaviour someone can check: a screen, a file, a test name.
- [ ] AC2: ...

## Notes
Optional. Plan: the plan's file. To-do 123. Out of scope: ...

## Blocked by
Optional, the fallback only: owner/repo#12, owner/repo#15
```

- **Criteria have ids**, written in the line. An id never changes and is never reused: a new criterion takes the
  highest id plus one, and a dropped one stays as `- [x] ~~AC3: text~~ (dropped)`. Proof, a brief and a build ledger
  all name a criterion by its id.
- On a write the tool wants 1 to 12 live criteria (more than 8 prints "consider splitting"), each one line of at most
  200 characters, and a why that is not empty. A change rewrites only the part it was asked to change; every other
  byte of the body stays.
- People edit issues on the website, so the reader accepts CRLF line endings, `* [ ]` and `- [X]`, any heading case,
  and a criterion typed with no id (it is flagged and given an id at the tool's next write). It ignores a heading
  inside a code fence, indented boxes and boxes outside the criteria. A heading it does not know is kept and shown as
  text. A story with no criteria is never dropped: it is listed with a `format` flag and cannot pass `check`.

## Blocked by

The truth is GitHub's own issue dependencies ("blocked by" on the issue page). `block` makes the link through the API
and writes the body's `## Blocked by` line only when the host refuses it; readers take both. A link that would close a
loop (A waits for B, B waits for A) is refused. A blocker does not have to be a story: a bug can block one. A story is
**ready** when every blocker is closed.

## The order

One open issue with the label `story-order`, in the repo the config names as `order`. Its body is a list, one story
per line, top first:

```markdown
1. owner/app#12
1. owner/app#7
1. owner/tools#3
```

(`1.` on every line: Markdown numbers them, and a move changes one line.) The reader also takes `2)` or `- ` before
the reference, `#n` for a story in the order's own repo, an issue's URL, and words after the reference. Other lines
are kept. A story's rank is its place among the stories that are still open; a story not in the list is unranked and
comes last, oldest first.

**Whose move it is.** GitHub's green icon only means "open", so each line carries a label after its reference:
`1. owner/app#12 — waiting on: you (2 open)`. The reader takes the reference only, so moving a line keeps its label.
The labels, first match wins (the number is the open criteria):

- `blocked by owner/app#7 (2 open)`: a blocker is open.
- `Claude: working (2 open)`: the bridge (`GET /v1/stories`, its `on` field) says a to-do or an agent is on it.
- `waiting on: you (2 open)`: the story has the `waits-on-owner` label, or every open criterion is the owner's (the
  `(owner)` marker, else the words `ownerOnly` knows).
- `waiting on: Claude (2 open)`: anything else.

A write replaces a label of this shape and leaves other words after the reference. `new`, `rank`, `close`, `tick`,
`untick` and `order --refresh` refresh every label in the same write; with no bridge answering, nothing counts as
"working". A change to a blocker or an owner label shows at the next of these (`order --refresh` forces it).

Every write of the order takes a lock (a file in the bridge's state folder), compares the issue with what it read just
before writing and refuses when it changed, and reads it back afterwards (trying once more when the change is not
there). It also removes a story's second line, and the lines of stories closed more than `doneDays` ago.

## Trust, and public and private repos

On a public repo anyone can open an issue or comment, so:

- A story counts only when its author is an owner, a member or a collaborator. One from anyone else is listed as
  **not trusted**, title only; its text is never printed, and the tool will not change it.
- A proof comment and a pull request count only from such an author.
- A blocker that is not a story, or not trusted, is shown as its reference and state, without its title.

A story is as public as its repo. The tool refuses to write a private repo's reference into a public issue (the why,
a criterion, a note, the fallback blocked-by line), and refuses an order issue in a public repo while any story repo
is private. A public story can wait for a private one only through GitHub's link, which GitHub shows only to people
who can see both.

## The commands

A `<ref>` is `owner/repo#12`, the issue's URL, or `#12` when `--repo` is given or only one repo is configured.

| Command | Does |
|---|---|
| `new --repo <owner/repo> --title <t> --why <w> --ac <c>...` | Checks the format (`--ac-owner <c>`, repeatable: a criterion only the owner can meet, written after the `--ac` ones with the `(owner)` marker), makes the `story` label if the repo lacks it, creates the issue, links `--blocked-by <ref>` (repeatable), puts it in the order (last, or `--top`, `--before <ref>`, `--after <ref>`, `--to <n>`), prints the reference and URL. `--plan <path>`, `--todo <n>` and `--note <text>` go into the notes. |
| `show <ref>` | The why, the criteria with ids, ticks and proof, blockers, what it blocks, rank, state, pull requests. What a worker reads. Refuses a story that is not trusted. |
| `list` | Open stories in rank order, unranked last. `--ready`: only those nothing blocks. `--repo <owner/repo>`: one repo's. |
| `next` | Every ready story with an open criterion Claude can meet and nobody on it, in rank order, up to `--count <n>` (default: the bridge's free worker slots, at least 1; else 4). Each line names the criteria for Claude and the owner's; one `passed over:` line names the stories left out (only the owner's criteria open, `waits-on-owner`, or someone on it). Who is on a story and the free slots come from the bridge (`GET /v1/stories`, `GET /v1/queue-ready`; `--bridge <url>`, `--bridge none` asks none). `--json`: `{stories, passed, count, bridge, errors}`. |
| `update <ref>` | `--title <t>`, `--why <w>`, `--note <text>`, `--ac-add <c>`, `--ac-add-owner <c>` (with the `(owner)` marker), `--ac-edit <id> <c>`, `--ac-drop <id>` (the last four repeatable). A criteria change adds a comment that says what changed. |
| `block <ref> --by <ref>`, `unblock <ref> --by <ref>` | Links or unlinks. Refuses a loop, and a private reference in a public body. |
| `rank <ref>` | With `--top`, `--before <ref>`, `--after <ref>` or `--to <n>`: moves one line of the order issue. Warns when the story lands above one of its own blockers. |
| `order --refresh` | Rewrites the label after each story's reference on the order issue (see "Whose move it is" under The order). `new`, `rank`, `close`, `tick` and `untick` do the same in their own write; `--no-labels` skips it. |
| `tick <ref> <id> --proof <text>` | Ticks one criterion and adds a comment whose first line is `AC2 met: <proof>`. |
| `untick <ref> <id>` | Clears the box and adds `AC2 unticked` (`--reason <text>`); the older proof no longer counts. |
| `check <ref>` | Exit 0 when every live criterion is ticked **with proof**; else exit 1 and the list. An open blocker is a warning here. `check <ref> --ready` answers "may work start": exit 1 while a blocker is open. |
| `close <ref>` | Closes as completed; refuses while a criterion is open or ticked without proof. `--not-planned --reason <text>` closes a story that will not be done. `--comment <text>` posts a closing note first (refused, and nothing closed, when it names a private story from a public one). Either way it leaves the order. |
| `pr-check <owner/repo#pr>` | The CI gate (below): exit 1 while a story the pull request closes has a criterion not ticked with proof. |
| `summary <ref>` | Prints the story's finished record. `--post` (a closed story only) writes it as one comment, or edits the one already there. `--not-done <text>` adds a line. |
| `backfill` | Closed stories (`--repo <owner/repo>`, else every configured repo) with no summary or with criteria not ticked with proof, and the pull requests that closed them. `--post` writes each one's summary. |
| `parts <ref> --part <title>... [--todo <n>]` | Story #460: each part becomes a GitHub sub-issue of the story (a title already there is kept, so it can run again) and a part of the story's to-do with its issue: `--todo`, else the notes' `To-do n`, else the open to-do on the story, else a new for-claude one. The coordinator then runs one worker per part, in order (brief line `Part: <n>`); a part's merge ticks it and makes the row ready for the next (TODO READY). `--bridge none`: the sub-issues only. |
| `recheck <ref> --workflow <file>` | Re-runs the newest `pull_request` run of that workflow for each open pull request that closes the story (the workflow's `recheck` job). `--wait <seconds>` (default 120): how long it waits for a run still going. |
| `init --repo <owner/repo>` | Makes the `story` label and, in the order repo, the `story-order` label and the order issue, pinned. |

`show`, `list`, `next`, `check`, `pr-check`, `summary` and `backfill` take `--json`. Exit codes: 0 done, 1 refused or failed (the reason on stderr), 2 a
command line the tool does not take.

**The owner's criteria** (to-do #1539). A criterion whose text ends `(owner)` (`(you)` reads the same) is one only the
owner can meet: a try on his device, his sign-off. One written without the marker counts as his when its text says
"tried", "on the phone/tablet/a device", "TestFlight", "App Store" or "the owner" (`tools/stories-format.mjs` `ownerOnly`;
the bridge's ready list uses the same rule). A story whose open criteria are all the owner's is passed over by `next`
and the queue, so it never hides the stories below it; mark the whole story with `wait-owner` when it cannot move at all.

**Proof.** A tick alone is not proof: anyone with write access can click a box on the website. `check` and `close`
therefore want, for each ticked criterion, a `met` comment for its id from a trusted author that is newer than its
last `unticked` one, and say "ticked without proof" otherwise.

**State.** From what GitHub shows, first match wins: `not-trusted`; `done` (closed as completed); `dropped` (closed
as not planned); `blocked` (a blocker is open); `doing` (a trusted pull request that closes it is open); `ready`.
"Who is on it" (which agent, which to-do) is the bridge's knowledge: this tool prints it as unknown, and the bridge's
list (below) names them.

## The bridge's list

The boards must show stories without holding a GitHub token, so a watcher on the Mac reads them and hands the bridge a
snapshot. The bridge stores and serves it; it makes no call to GitHub and holds no token (`bridge/stories-store.mjs`).

- **The Stories watcher** (`tools/stories-poll.mjs`, off until turned on) runs every 5 minutes with `gh` and the same
  code as this tool. Its settings are the `stories` part of `watchers.json`: `on`, `repos`, `order`, `doneDays`. They
  are set through the bridge's watcher settings, from this Mac:
  `POST /v1/watchers/stories {"on": true, "repos": ["owner/app", "owner/tools"], "order": "owner/tools"}`. It cannot be
  turned on with no repos.
- **`GET /v1/stories`** (`?since=<last>` answers `unchanged` while nothing moved) gives `repos`, `order`, `errors`,
  `next` and `stories` in rank order: ranked, then unranked oldest first, then the ones closed in the last `doneDays`.
  Each story has its title, why, criteria (`id`, `text`, `done`, `dropped`), notes, `blockedBy` and `blocks`, `prs` (a
  pull request that closes it, or one whose text says `Part of` it: `part`), `on` and one `state`.
- **`work`** (story #399, on `GET /v1/stories` once stories are set up) is the work order the Plan tab opens on, from
  `bridge/queue.mjs` `workQueue`: the same function the QUEUE READY line and the Stop hook's work check
  (`GET /v1/queue-ready`) read, so the three never disagree. `running` (live workers, oldest first), `next` (ready
  for-claude to-dos by priority then age, then ready stories with a criterion Claude can meet, in rank order) and
  `later` (Claude's to-dos and stories that wait, each with `waits`: a to-do, agent, change, start time, story, the
  owner's mark or a hold). Its mark joins `last`, so `?since=` answers in full when only the work moved. The board makes
  the words (`views/work-order.mjs`).
- **`on`** is who is on it: the open to-dos that carry the story and the live agents on those to-dos, plus a hand-made
  agent row that carries it. A to-do gets its story with `--todo-add ... --story owner/repo#12` or
  `--todo-story <to-do> owner/repo#12` (`none` clears it); a hand-made agent row with
  `--agent-start <id> --story owner/repo#12`. The bridge checks the shape only. An agent in `on` also carries where its
  work is, when its row has it (story #177): `repo`, `branch`, `worktree` and `change` (a Changes row id).
- **`state`**, first match wins: `not-trusted` (title only), `done`, `dropped`, `blocked` (a blocker is open; `worked`
  when someone is on it anyway), `doing` (an agent on it is running or queued, or a trusted pull request is open),
  `ready`. `next` is the first ready story nobody is on.
- A repo that could not be read is listed with its `error` and keeps the stories it had: a failed read never empties
  the list or reads as "all closed". When the order issue could not be read, the stories keep their ranks.
- `POST /v1/stories` is taken only from a process on this Mac (the watcher's `--stories-sync-file`), never from a web
  page, the board or the app. At most 20 repos and 300 stories; a bad field refuses the whole post.
- **`POST /v1/stories/order`** `{"ref": "owner/app#12", "before": "owner/app#9"}` (or `"after"`, or `"top": true`) is
  the owner dragging a story in the Plan's Up next (story #399): on the Mac's keyed board or a paired device, his tap only (actor rule
  `story-order`; Claude ranks with `rank`). The bridge puts the move into its snapshot at once, so the Plan and the
  coordinator's next pick (`GET /v1/queue-ready`, the Stop hook's "ready stories") follow it, and keeps it in
  `stories-talk.json` until the watcher's next pass has written it to the order issue (the same write as `rank`) and
  said so; each sync before that gets the move again. A move the order issue refuses is dropped, and the next read
  puts the order back as the issue has it.
- The "Issues and plans" watcher leaves out an issue labelled `story` or `story-order`, so a story assigned to you is
  not a second time in To do.

## Asking a question on a story

Write a comment on a story (or on the order issue) and Claude answers under it.

- On its next pass the Stories watcher hands the bridge each new comment by an owner, a member or a collaborator, and
  the bridge shows it in chat as one message: `[re story owner/repo#12] <your comment>`. Each comment is a message
  once, also across a bridge restart; comments from before the watcher was first on are history.
- Anyone else's comment is never read. Everything Claude and the tools post goes out with your own `gh` login, so it
  is told apart by its text: every comment this repo's code writes (this tool's proof lines, untick and
  `Criteria changed:` notes, `close --comment` and `Not planned:`, Claude's answers, `--feedback` and live-merge's
  pull request notes) ends with a hidden mark, `<!-- roundhouse:claude -->` (`CLAUDE_MARK` in
  `tools/stories-format.mjs`; GitHub does not show it). A comment with the mark is never a question. Older comments
  are told apart as before: an answer starts with `(Claude)`, and the tool's notes by their first words.
- So Claude comments on a story only through this tool (`close --comment` for a closing note), never with
  `gh issue comment`: that comment has no mark and would come back to chat as yours.
- Claude answers the message like any other (`--done <row> "<answer>"`). The answer goes to chat, and the bridge asks
  the watcher to run: it posts `(Claude) <answer>` (with the mark) as a comment on that story. If GitHub refuses, the
  next pass tries again, for a day. An answer is posted once.

## Setting it up

1. Say which repos hold stories and which holds the order issue. The tool reads
   `{"repos": ["owner/app", "owner/tools"], "order": "owner/tools", "doneDays": 14}` from `--config <file>`, else from
   the `stories` part of `watchers.json` in the bridge's state folder (the Stories watcher's settings, above;
   `--watchers <file>` names another), else from
   `stories-config.json` in that folder. `--repos <a,b>`, `--order <owner/repo>` and `--done-days <n>` replace a key
   for one run. At most 20 repos; `doneDays` is 1 to 90.
2. `node tools/stories.mjs init --repo <owner/repo>` once per repo. In the order repo it also makes the order issue.
   If any story repo is private, the order repo must be private too.
3. Write the first story with `new`, or ask Claude to.

The tool uses `gh` and its stored login for everything; it holds no token. `--state-dir <dir>` names the state folder
for one run, `--lock-wait <seconds>` (default 60) how long a write waits for another, and `--gh "<command>"` replaces
`gh` (the tests' fake forge, `tests/helpers/fake-gh-stories.mjs`).

## Pull requests close stories

- A pull request that finishes a story says `Closes #12` in its body. GitHub closes the story when it merges into the
  default branch.
- One that covers only some criteria says `Part of #12`, and the story stays open.
- Before the merge, tick the criteria it covers with proof; `check` is the gate, and in a repo with the stories
  workflow GitHub runs it too (below). Open the PR with `Part of #12` and change it to `Closes #12` once `check`
  passes: the check then runs once, green.
- A pull request in a public repo never names a story in a private one.

## The finished record

The story, not the pull request, is where the finished record lives (story #173). Someone who opens a closed story
reads it all there: each criterion ticked with its proof, and one summary comment.

- **The summary** (`summary <ref>`): `## Summary`, then how it closed, **What changed** (each merged pull request that
  closed it or says `Part of` it, with the first paragraph of its body), **Criteria** (each with its proof, or "Not
  met"), **Pull requests and commits** (merge commit and up to 20 commits each), **Screenshots** (every image linked or
  named in a proof, a pull request's body or a trusted comment on the story) and **Not done** (criteria not ticked with
  proof, dropped ones are struck through, the "Not planned" reason, `--not-done` lines). Only trusted authors' pull
  requests count. A public story never names a private repo: a private repo's pull request is left out, and a private
  reference is blanked.
- **One per story.** It ends with a hidden mark, `<!-- roundhouse:story-summary -->` (`SUMMARY_MARK`). A marked comment
  from a trusted author or from `github-actions` is edited in place; anyone else's is ignored.
- **When it is written.** `close` writes it just before it closes the issue. A merge that closes the story fires the
  stories workflow's `summary` job, which edits that comment or writes the first one. `backfill --post` writes it for
  stories that closed before this existed.

### The stories workflow (GitHub)

`.github/workflows/stories.yml` is a reusable workflow; this repo calls it from `.github/workflows/stories-gate.yml`.
Its jobs, by the caller's event:

- **gate** (`pull_request` opened, edited, pushed, reopened): `pr-check`. It reads which issues the pull request closes
  from GitHub (`closingIssuesReferences`, which also has links made in the sidebar) and from its body's closing
  keywords (`close`, `closes`, `closed`, `fix`, `fixes`, `fixed`, `resolve`, `resolves`, `resolved`; never `Part of`),
  only when it goes into the default branch. Each that is a trusted story must pass `check`'s gate; a non-story, an
  untrusted story or one the token cannot read is skipped (the last with a warning).
- **recheck** (a trusted comment on a story, or a story edited): a tick or an untick writes a comment, so the gate of
  each open pull request that closes the story is re-run (`recheck`). A refused re-run is a note, not a failure.
- **summary** (a story closed): `summary <ref> --post`.

Another repo turns it on with this file (`.github/workflows/stories-gate.yml`); the tools come from this repo's `main`
(`with: {tools-ref: <ref>}` names another):

```yaml
name: stories
on:
  pull_request:
    types: [opened, edited, synchronize, reopened]
  issue_comment:
    types: [created, edited, deleted]
  issues:
    types: [closed, edited]
permissions: { contents: read, pull-requests: read, issues: write, actions: write }
jobs:
  stories:
    uses: joshcough/roundhouse/.github/workflows/stories.yml@main
```

`issue_comment` and `issues` runs use the default branch's copy of the file, so a re-run and the summary start working
once it is merged. The check is not a required one until the repo's branch rules say so.

## Workers start from a story

- The coordinator finds or writes the story for an outcome-sized ask, adds the to-do with `--story <ref>`, and starts
  no worker while `check <ref> --ready` fails (it says what blocks the story). The brief carries
  `Story: <ref> AC1,AC3` (the criteria this job covers; none listed = all) and `PR body: Closes <ref>` or
  `Part of <ref>`.
- The worker reads those criteria with `show <ref>`; they are its done-test, word for word. build-loop records each as
  a ledger criterion with `story_ac` (`tools/loop-ledger.mjs`); a checker that calls one vague gets a needs-decision,
  not a rewrite. review-loop's intent finder reports a criterion the diff does not meet as a finding with `story_ac`,
  and the ledger lets it block or be refuted, nothing lighter.
- Once the loop's gate passes and the PR is open, `loop-ledger.mjs story-ticks --pr <url>` ticks each met criterion
  with the ledger's evidence and the commit. A criterion judged by hand with no artifact stays open and is named in the
  report. The PR opens with `Part of`; it is changed to `Closes` only once `check` passes.
- When the worker reports, the coordinator accepts done only when `check` passes (`Closes`) or the brief's criteria
  are ticked with proof (`Part of`). After the merge it confirms the story closed and names the stories it freed.

## The board's Plan lane

The board shows the bridge's list as the **Plan** lane (a chip on every board, beside the other lanes; read-only).
`board/src/Component/PlanPanel.purs` draws it, `board/src/Component/PlanHelpers.purs` holds its rules, and
`board/src/Component/PlanList.purs` holds the row, group and page drawing it shares with the issue tracker's lane (story #177).

- **The list**: each story's rank, title, repo, state (Ready, Doing, Blocked, Done, Dropped, Not trusted: a word with
  its colour) and criteria as "2 of 5" with a thin bar. A blocked story says "Blocked by:" and the first open blocker's
  title ("and 2 more" for the others). Chips narrow it to one repo or to Ready only; the lane bar's filter matches
  titles and references.
- **Groups** (story #177), each in rank order (not ranked ones last, marked "Not ranked yet"): **Up next** (open, no
  agent on it and no open pull request), **In progress** (an agent on it, paused too, or an open pull request) and
  **Done** (closed lately, folded; one closed with criteria still open says so). Ready only draws Up next alone.
- **Live work** (story #177): under a story with an agent on it, one line each for the agent (opens its Work row), the
  branch (the forge's branch page when a pull or merge request url gives the repo; never guessed), the worktree path
  with a Copy button, and the pull request (the agent's change, else the story's open one). A story with only a to-do
  or a pull request names that instead.
- **Graph** (story #177): the lane header's List | Graph switch (saved like To do's and MRs') draws the stories the list
  shows as boxes, an arrow from the story that blocks to the one that waits. A blocker the filters hide, a closed story
  and an issue that is not a story on the list are kept for their arrow, dimmed. A tap on a story's box opens its page;
  Back returns to the graph. Wide opens it over the board.
- **A story's page** opens inside the lane: the why, the criteria with their ids, Blocked by and Blocks (a story on
  the list opens its page; anything else links to the forge), who is on it (each opens its Work or To do row), the pull
  requests, Open on GitHub, and "Ask in chat to change this story". Back returns to the story a jump came from, else to
  the list.
- **Tags**: a Work or To do row whose story the bridge names (its `on` list) carries a Story tag that opens it.
- **When there is nothing to show** it says what to do: the watcher is off (with a button to its settings), its first
  list is not in yet, no stories yet (ask Claude to write one), a repo that could not be read (its stories stay), or a
  bridge too old to have the list.
- **The issue tracker's lane** looks and works the same way (story #177): the issues of the lists picked, grouped Up
  next, In progress and Done by the tracker's status category in the lists' order, each row a summary, its key, its
  status as the state word, its type and assignee, and a page (Status, Assignee, Type, In lists, a link to the
  issue). It is on every board: until the tracker is connected it shows made-up issues under a note that says so and
  how to connect it.
- **Settings > Watchers > Stories**: on or off (it waits for a first repo), the repos (add by `owner/repo`, remove),
  the repo of the order issue, and how long closed stories stay.
