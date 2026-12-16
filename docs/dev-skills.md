# Dev skills: build-loop and review-loop

Two skills a worker can run instead of a hand-written checklist. Both follow ordinary engineering practice:

- **The writer is not the checker.** A builder agent writes code; a separate checker agent, which has no edit tools,
  judges it from the diff and the check logs, never from the builder's own account. Each checker task starts fresh.
- **Criteria are fixed before the work.** build-loop turns the task into one-behaviour acceptance criteria, has the
  checker look for gaps, then freezes them. Only the user changes one afterwards.
- **A findings ledger on disk.** Criteria, findings, check runs and commits live in one JSON file per branch, outside
  the working tree. Resuming, the gate and the proof in the report are read from it, not remembered.
- **A baseline.** Checks run once on the base commit, so a test that already failed is not blamed on the branch.
- **Small reviewable steps.** One commit per round; no amend, no rebase inside a loop.
- **A review gate tied to HEAD.** The gate passes only when the last review covered the current commit and nothing
  blocking is open. A commit after the review fails it.

| Piece | File |
|---|---|
| Build in checked rounds | `claude/skills/build-loop/SKILL.md` |
| Review, then fix rounds | `claude/skills/review-loop/SKILL.md` |
| Rules both share | `claude/skills/_loop/rules.md` |
| Builder agent (edit tools) | `claude/agents/rh-builder.md` |
| Checker agent (Read, Glob, Grep, Bash only) | `claude/agents/rh-verifier.md` |
| The ledger | `tools/loop-ledger.mjs` |
| Per-repo config reader | `tools/repo-config.mjs` |
| A skill's steps for a brief | `node tools/brief-steps.mjs --skill build-loop` |

## Which skills a machine runs

1. **The coordinator's `## Dispatch` is the switch.** Each line names what a worker runs for a kind of job. A machine
   whose Dispatch names its own build and review skills never runs these; one that names these (as
   `claude/templates/coordinator.generic.md` does), or names nothing for the job, gets them. A worker runs only the
   skill its brief names.
2. **Per repo**, `.roundhouse.json` may name the loop: `"loop": {"build": "<skill>", "review": "<skill>"}`. One
   machine can then mix: one repo uses its own skills, another uses these. When both name one, Dispatch wins.
3. **Not installed at all**: `install.sh --no-dev-skills` (or `claude/tools/install.sh --no-dev-skills`) leaves both
   skills and both agents out of the profile. With no Dispatch line and no dev skills, the coordinator falls back to
   its built-in checklist.

`node tools/repo-config.mjs <repo> --pick build|review [--dispatch <skill>]` answers this in one line of JSON:
`{"skill": "build-loop", "from": "default"}` (`from` is `dispatch`, `repo`, `default` or `none`).

## Per-repo config: `.roundhouse.json`

Committed at the repo's root by its owner. Every key is optional.

```json
{"base": "main",
 "checks": [{"name": "build", "command": "make build"}, {"name": "unit", "command": "make test", "lock": "db"}],
 "format": "make fmt",
 "loop": {"build": "build-loop", "review": "review-loop"},
 "criteria": "auto",
 "max_rounds": 6,
 "extra_finders": []}
```

- `checks`: what proves the branch works; each runs through `tools/light.sh` with its output kept in a log.
- `criteria`: `ask` makes build-loop always return the drafted criteria to the user before building; `auto`
  (default) freezes them when the checker finds nothing missing or conflicting.
- `extra_finders`: extra review finders run beside the checker when installed (off by default).
- Keys for later phases (`app`, `stack`, `errors`, `prepush`, `fast_check`, `gate`) are accepted and ignored for now.

With no file, checks come from the coordinator config's `## Repos` test command for the repo (unless it has
`<placeholders>`), else from discovery: Makefile targets, `package.json` scripts, Cargo, Go, SwiftPM, pytest. Discovery
reads files; it runs nothing. Every default taken is listed in the config's `notes` and goes into the worker's report.
`node tools/repo-config.mjs <repo>` prints the result.

## The ledger

`node tools/loop-ledger.mjs <command> --repo <worktree> --kind build|review`. The file is
`<git common dir>/roundhouse/loops/<branch>.<kind>.json`, with the check logs and a copy of the task beside it.

| Command | Does |
|---|---|
| `init [--base <ref>] [--from <sha>] [--task <file>] [--max-rounds n]` | starts a ledger, or resumes the existing one |
| `record <event> --json '<object>'` | one event: `criterion`, `freeze`, `round`, `verdict`, `finding`, `triage`, `response`, `ruling`, `checker-start`, `checker-end`, `final` |
| `check <name> \| --all [--baseline]` | runs checks through `tools/light.sh`, records exit code and log |
| `status` | the ledger as JSON |
| `gate` | exit 0 only when the ledgers of this branch cover HEAD with nothing open |
| `report` | `proof`, `not_done`, `status`, `question`, `default` for the worker's JSON report |
| `story-ticks [--pr <url>] [--dry-run]` | after the gate passes: ticks each met criterion with a `story_ac` on its story (docs/stories.md, "Workers start from a story") |

Rules it enforces (a broken rule is refused with exit 1 and the reason):

- A finding needs a file, a line and a failure scenario (what input or state, and what goes wrong).
- Triage: only a high-confidence finding the author could not refute may block; a low-confidence one is an open
  question; a matter of taste is dismissed. Making a finding lighter than its severity calls for needs `mitigated_by`.
  Data-loss, security and money findings are never made lighter; they block, or they are refuted with a reason.
- A blocking finding cannot be deferred, and is resolved only with its test shown failing before the fix
  (`fails_before`) or a stated reason no test can show it.
- Criteria are frozen before the first round. A criterion judged by a check is met only by a passing run of that check
  at HEAD; one judged by hand only with an artifact file.
- A round needs a new commit on top of the last one and a clean tree.
- A checker task that changed the repo (HEAD or any file) is void.
- An item reopened twice, or a dispute rejected twice, turns the report into `needs-decision` with a default.
- A finding with `story_ac` (a story's criterion the diff does not meet) blocks, or is refuted and dismissed.

After both loops ran on a branch, the review's final pass covers HEAD for both; the build's criteria must still be
met. The report's `status` is `done`, `needs-decision`, `failed` or `in-progress` (keep going).

## Landing: `live.sh --try`

Both loops end, once the gate passes, by landing the branch the fast way (to-do #545; `claude/skills/_loop/rules.md`
"Landing"): push, open the PR, `tools/live.sh <repo> --try <branch> <sha> --worktree <worktree>`, `--build`, then
finish. `--try` runs only the fast tier (the build and the tests for the changed files, no simulator) and puts the
branch in `live` as "trying"; the whole suite then runs queued in the background and GitHub's checks run as usual.
Either failing drops the branch from `live` and files a to-do; the merger lands it only once both passed.
build-loop leaves the landing to review-loop when that runs next on the branch; `--review-only` never lands.
docs/setup.md "The live branch" has the details.

## Not in this phase

Reworking an open change after review comments, proving a change in the running app, per-worktree port slots, named
locks in `tools/light.sh`, a check-log summariser, and wiring the gate into `tools/live.sh` itself come later.
Workers never post to a forge from these skills; a review of someone else's branch returns draft comments in
`handoff`.

## Credit

The review method (finding kept apart from triage, intent and standards reviewed separately, a self-audit and a
realist check per finding, evidence for every claim) is adapted from oh-my-claudecode (MIT); see
`THIRD-PARTY-NOTICES.md`.
