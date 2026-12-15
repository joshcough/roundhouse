# Stories: a planned backlog with acceptance criteria

A to-do is today's job. A **story** is one outcome someone would notice, with how we will know it is done: a why,
acceptance criteria, what it waits for, and its place in one planned order. Stories live in GitHub Issues, so a pull
request that says `Closes #12` closes the story when it merges.

One command line writes and reads them, so the format is kept by code and not by remembering a template:

```
node tools/stories.mjs <command> [arguments] [flags]
```

The `stories` skill (`claude/skills/stories/SKILL.md`, installed with the coordinator skill) tells Claude when an ask
is a story and when it is a to-do, and how to write a good one. The design, with the parts that are not built yet (the
bridge's snapshot, the board's Plan lane, the hooks in the build skills), is in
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
| `new --repo <owner/repo> --title <t> --why <w> --ac <c>...` | Checks the format, makes the `story` label if the repo lacks it, creates the issue, links `--blocked-by <ref>` (repeatable), puts it in the order (last, or `--top`, `--before <ref>`, `--after <ref>`, `--to <n>`), prints the reference and URL. `--plan <path>`, `--todo <n>` and `--note <text>` go into the notes. |
| `show <ref>` | The why, the criteria with ids, ticks and proof, blockers, what it blocks, rank, state, pull requests. What a worker reads. Refuses a story that is not trusted. |
| `list` | Open stories in rank order, unranked last. `--ready`: only those nothing blocks. `--repo <owner/repo>`: one repo's. |
| `next` | The first ready story. |
| `update <ref>` | `--title <t>`, `--why <w>`, `--note <text>`, `--ac-add <c>`, `--ac-edit <id> <c>`, `--ac-drop <id>` (the last three repeatable). A criteria change adds a comment that says what changed. |
| `block <ref> --by <ref>`, `unblock <ref> --by <ref>` | Links or unlinks. Refuses a loop, and a private reference in a public body. |
| `rank <ref>` | With `--top`, `--before <ref>`, `--after <ref>` or `--to <n>`: moves one line of the order issue. Warns when the story lands above one of its own blockers. |
| `tick <ref> <id> --proof <text>` | Ticks one criterion and adds a comment whose first line is `AC2 met: <proof>`. |
| `untick <ref> <id>` | Clears the box and adds `AC2 unticked` (`--reason <text>`); the older proof no longer counts. |
| `check <ref>` | Exit 0 when every live criterion is ticked **with proof**; else exit 1 and the list. An open blocker is a warning here. `check <ref> --ready` answers "may work start": exit 1 while a blocker is open. |
| `close <ref>` | Closes as completed; refuses while a criterion is open or ticked without proof. `--not-planned --reason <text>` closes a story that will not be done. Either way it leaves the order. |
| `init --repo <owner/repo>` | Makes the `story` label and, in the order repo, the `story-order` label and the order issue, pinned. |

`show`, `list`, `next` and `check` take `--json`. Exit codes: 0 done, 1 refused or failed (the reason on stderr), 2 a
command line the tool does not take.

**Proof.** A tick alone is not proof: anyone with write access can click a box on the website. `check` and `close`
therefore want, for each ticked criterion, a `met` comment for its id from a trusted author that is newer than its
last `unticked` one, and say "ticked without proof" otherwise.

**State.** From what GitHub shows, first match wins: `not-trusted`; `done` (closed as completed); `dropped` (closed
as not planned); `blocked` (a blocker is open); `doing` (a trusted pull request that closes it is open); `ready`.
"Who is on it" (which agent, which to-do) is the bridge's knowledge and prints as unknown until the bridge serves
stories.

## Setting it up

1. Say which repos hold stories and which holds the order issue. The tool reads
   `{"repos": ["owner/app", "owner/tools"], "order": "owner/tools", "doneDays": 14}` from `--config <file>`, else from
   the `stories` part of `watchers.json` in the bridge's state folder (`--watchers <file>` names another), else from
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
- Before the merge, tick the criteria it covers with proof; `check` is the gate.
- A pull request in a public repo never names a story in a private one.
