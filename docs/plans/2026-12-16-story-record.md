# A finished story is the one place to read what was done (story joshcough/roundhouse#173, to-do 938)

Josh #1035: #147 closed by PR #154 with no criterion ticked and no comment; the facts were only in the PR. The story,
not the pull request, is where the finished record lives.

## Acceptance criteria (word for word, the done-test)

- AC1: A PR that says 'Closes #n' for a story fails a GitHub check while that story's criteria are not all ticked with proof
- AC2: Closing a story posts one summary comment on it: what changed, each criterion with its proof, PRs and commits, screenshots, what was not done
- AC3: Every story already closed without ticks gets that summary backfilled from its PRs, criteria ticked where the PR proves them
- AC4: The stories skill and worker briefs say the story, not the PR, is where the finished record lives

## Design

### 1. `stories pr-check <owner/repo#pr>` (AC1)

- Reads the pull request (one GraphQL query, `StoryPrCheck`): body, base branch, and GitHub's own
  `closingIssuesReferences` (what GitHub will close on merge, also links made in the sidebar). Union with the body's
  closing keywords (`close[sd]?|fix(e[sd])?|resolve[sd]?` + `#n` / `owner/repo#n` / issue URL), so a body edit that the
  sidebar has not caught yet still counts. `Part of #n` is never a close.
- Each referenced issue: not a story (no `story` label): skipped, said. A story whose author is not trusted: skipped,
  said (it is not our record). A story: `F.gate(parsed, comments)`, the same gate as `check`. Not readable (another
  repo the token cannot see): a warning, not a failure (a public repo's CI cannot read a private story).
- Exit 1 when any story fails the gate, listing each open or unproven criterion and the `tick` command that fixes it.
  Exit 0 when every story passes or the PR closes no story. `--json`.
- Needs no config: the PR's repo is the default repo for `#n`.

### 2. `stories summary <ref> [--post] [--not-done <text>] [--json]` (AC2)

One comment, built only from what GitHub holds (one GraphQL query, `StoryRecord`: comments with id and author,
closing pull requests and pull requests that cross-reference it, with title, body, state, merged, merge commit and
commits):

```
## Summary
State: closed as completed (2026-12-16)
### What changed
- #154 Stories: one CLI and a skill ... (merged, 2235531): <first paragraph of its body, at most 400 chars>
### Criteria
- [x] AC1: <text>
  Proof: <proof>
- [ ] AC3: <text>
  Not met.
### Pull requests and commits
- #154 merged, merge commit 2235531: 5838bd9 <headline>; ... (at most 20 commits per PR, "and n more")
### Screenshots
- <every image link or .png/.jpg/.gif path found in proofs, closing PR bodies and trusted story comments, each once>
### Not done
- AC3: <text> (open | ticked without proof) ; dropped criteria; --not-done text; "Not planned: <reason>"; or "Nothing."
<!-- roundhouse:story-summary --> <!-- roundhouse:claude -->
```

- PRs counted: closing PRs and `Part of` PRs (the poll's `partOf` rule), trusted authors only.
- `--post`: one summary per story. A comment carrying the summary mark from a trusted author or from
  `github-actions` (the CI's bot) is edited in place (PATCH); otherwise a new comment. Re-running never adds a second.
- Capped at 60,000 characters (GitHub's limit is 65,536).
- `close` (completed and not planned) posts the summary **before** it closes the issue, so the CI run that the close
  fires finds it and edits it instead of adding a second.

### 3. The GitHub workflow (AC1, AC2), callable from another repo

`.github/workflows/stories.yml`, `on: workflow_call` (input `tools-ref`, default `main`), three jobs chosen by the
caller's event:

- `gate` (`pull_request`: opened, edited, synchronize, reopened): `node tools/stories.mjs pr-check
  <repo>#<number>`; its exit code is the check.
- `recheck` (`issue_comment` created/edited/deleted on an issue labelled `story`, not a PR): a tick or untick writes a
  comment, so the PR check must re-run: for each open PR whose `closingIssuesReferences` names this story, re-run the
  newest run of the caller workflow for that PR's head commit (`gh run rerun`). The gate reads the PR and the story live,
  so a re-run sees the new tick.
- `summary` (`issues` closed, labelled `story`): `node tools/stories.mjs summary <ref> --post`.
- Tools: in joshcough/roundhouse the job's own checkout (so a PR tests its own gate); in any other repo it checks out
  joshcough/roundhouse at `tools-ref` into `.roundhouse` (public, no token needed).
- `GH_TOKEN: github.token`. Permissions the caller grants: `contents: read, pull-requests: read, issues: write,
  actions: write`.

Roundhouse's own caller: `.github/workflows/stories-gate.yml` with the three triggers and `uses:
./.github/workflows/stories.yml`. A Night Roll repo later adds the same file with
`uses: joshcough/roundhouse/.github/workflows/stories.yml@main` (docs/stories.md shows it).

### 4. `stories backfill [--repo <owner/repo>] [--post] [--json]` (AC3)

Lists every closed story (completed) in the repo(s) whose gate fails or that has no summary comment: its open and
unproven criteria and the pull requests that closed it (number, title, merge commit). With `--post`, posts or updates
each one's summary. Ticking stays a judgement and goes through `tick` with proof, one criterion at a time, only where
the merged PR or a test proves it; the rest stay open and the summary says "Not met".

Run on #146 to #150 (and #151 if it lacks a summary): read each PR and its tests, `tick` what they prove, then
`backfill --repo joshcough/roundhouse --post`. Each summary's link goes in AC3's proof.

### 5. Skill and brief text (AC4)

- `claude/skills/stories/SKILL.md` "Done": the story holds the finished record: ticks with proof, then the summary;
  the PR is not the record. `pr-check` is the gate CI runs.
- `claude/skills/_loop/rules.md` "A story in the brief": the same in one line.
- `claude/skills/coordinator/SKILL.md`: the brief's `PR body: Closes <ref>` line adds "the record is the story's" (few
  words: the token budget test).
- claude-skills repo (worktree claude-skills-wt/story-record): nr-full "Story" and nr-ship 2d say the story, not the
  PR, is where the finished record lives; CI's stories check must be green.
- docs/stories.md: the commands, the workflow and how another repo calls it.

## Tests (written first, each fails before the code)

`tests/stories-record.test.mjs`, against the fake forge (extended for `StoryPrCheck`, `StoryRecord`, comment PATCH):
- AC1: pr-check exits 1 for a PR whose body says `Closes #n` for a story with an open criterion, and for a ticked one
  without proof; 0 after `tick ... --proof`; 0 for `Part of #n`; 0 for a non-story; counts a sidebar link
  (closingIssuesReferences) with no keyword.
- AC1: the workflow file: `workflow_call`, the gate job runs `pr-check`, the caller in this repo triggers on
  pull_request and calls it (parsed as text: no YAML package).
- AC2: summary text has each section; proof per criterion; screenshots found; not-done lists open ones; `close` posts
  exactly one summary before the close; `summary --post` twice leaves one comment (edited); a bot-authored summary is
  edited, an untrusted one carrying the mark is ignored.
- AC3: backfill lists closed stories with open criteria and no summary; `--post` posts one per story and is idempotent.
- AC4: tests/docs-check-style assertion that the stories skill, rules.md and the coordinator name the story as the
  record (one regex each).

## Not doing

- No branch protection change (the check is visible on the PR; making it required is Josh's call).
- No UI change.

## Questions (with the default used)

- Stories closed as not planned get a summary too? Default: yes, the summary says "Not planned: <reason>".
- A PR that closes a story in another repo CI cannot read: default warn and pass (the local `check` still applies).

## Plan review (Fable, 2026-12-16): what changed

- A `Closes` PR would start red (ticks come after the PR opens): the PR now opens with `Part of` and is edited to
  `Closes` once `check` passes (rules.md, the skill, docs). `recheck` waits for a run still going (`--wait`, 120 s) and
  a refused re-run is a note, never a failure (an `issue_comment` run paints main).
- `recheck` and the CI `summary` run only from main's copy: this PR's own gate is re-run by hand after the ticks; the
  CI summary on #173 is checked after the merge.
- A public story's summary leaves out a private repo's pull requests and blanks a private reference.
- Body keywords count only for a PR into the default branch.
- A story edited on the website (`issues: edited`) re-runs the gate too.
- Per-job permissions in stories.yml; the caller grants the union.
- Backfill runs over every configured repo, not only roundhouse #146-#150.
- Partial GraphQL errors (an unreadable closing issue) keep the data.
- Found while running the backfill: a second `--post` without `--not-done` dropped a hand-added note; notes are now kept
  (`- Note:` lines).
