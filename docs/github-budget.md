# GitHub budget

Every GitHub watcher (CI failures, Issues and plans, Changes, Stories, Actions minutes), the Stories CLI
(`tools/stories.mjs`) and the live merger (`tools/live-merge.mjs`) use the same `gh` login, so they share its limits:
5,000 GraphQL points and 5,000 REST calls an hour, plus GitHub's secondary limits on bursts.

## When GitHub limits us

`tools/github-limit.mjs` is the one place that knows. When a call is answered "rate limit" (primary or secondary):

- it asks GitHub when the limit ends (`gh api rate_limit`, which costs nothing): a used-up resource waits for its reset
  time; a secondary limit (remaining is not 0) waits 5 minutes, then 10, 20, at most 60; no answer waits 15 minutes;
- it writes that time to `<bridge state>/github-limit.json`;
- every GitHub caller reads that file first and makes no call until then: the bridge's scheduler starts no GitHub
  watcher, the Stories CLI answers "GitHub is limiting us until HH:MM" without calling, the live merger skips its pass.

The watcher's line on the board says **paused: GitHub is limiting us until HH:MM** (state `limited`, amber), once: it is a wait,
not a failure, so it never backs off further, never counts toward the three failed passes that file a For You row, and
the next pass runs when the limit ends. A watcher pass that hits the limit prints a `WATCHER-WAIT {"until", "note"}`
line and exits 0; a pass that only says "rate limit" in its error (an older script, a forge CLI's own words) is taken
the same way.

## GitLab

On a GitLab bridge the CI failures watcher talks to GitLab (`tools/gitlab-ci-watch.mjs`), and `tools/gitlab-limit.mjs`
does the same job for GitLab's limit: a call answered HTTP 429 waits until the time in its `Retry-After` (seconds or
a date) or `RateLimit-Reset` header, else 5 minutes, then 10, 20, at most 60. The time goes to
`<bridge state>/gitlab-limit.json`; the scheduler starts no GitLab pass before then and the line says **GitLab is
limiting us until HH:MM**. The two files are separate: GitHub's limit never holds back a GitLab pass, nor the reverse.
A pass costs one call for the project list, one per project that was active in the last day, has a red row or is due
its hourly sweep, and two more (failed jobs, one log) per new failure.

## Where the calls go (measured 2026-12-16)

How it was measured: `gh api rate_limit` (free) before and after; GitHub's own dry-run price of each query
(`rateLimit(dryRun:true){cost}`); every `gh` process on the Mac sampled for 22 minutes (11:39 to 12:01) with its
parent, so each call is put down to its source (short calls slip between samples: those counts are a floor); the
watchers' history and state files of both bridges. At 11:39 the hour had used 3,880 of 5,000 GraphQL points and only
24 REST calls: the problem was GraphQL.

Both bridges run this code. The home bridge (127.0.0.1:8788) runs every GitHub watcher. The other bridge on this Mac
runs only Disk space and Worktree cleanup (no repos), so it makes no GitHub calls of its own; only its Settings page asks
`gh api user` and `user/orgs` (2 REST calls per 10 minutes while open). Turning off GitHub watchers on a GitLab host is
story #175.

An hour with every watcher on, the home settings (5-minute watchers, 6 story repos, 116 CI repos, 2 live branches):

| Source | Before: GraphQL points | Before: REST | After: GraphQL points | After: REST |
|---|---|---|---|---|
| Stories watcher: 7 lists a pass (6 repos + the order), 23 points each, 12 passes | ~1,930 | ~0 | ~250 (one query, 21 points) | ~0 |
| Stories CLI in Claude sessions: `list`/`show`/`next` read every repo at 44 points (308 a call), `rank` twice (616) | ~800 to 1,500 when busy | ~10 | ~80 to 150 (28 a read) | ~10 |
| Live merger: `gh pr view` + `gh pr checks` per live branch, every 2 minutes | ~120 | ~0 | ~120 | ~0 |
| `tools/live.sh` (workers recording a pass: `gh pr view`) | ~55 | ~5 | ~55 | ~5 |
| CI watcher: `gh repo list` per owner a pass; runs of each pushed, red or billing-blocked repo a pass, the rest hourly | ~25 | ~300 | ~25 | ~60 (ETag: an unchanged repo's 304 is free) |
| Changes watcher: 3 searches a pass (search limit), `gh pr view` only for a change that moved | ~15 | 36 search | ~15 | 36 search |
| Changes watcher's review comments (story #178, after this table was measured): one `gh api graphql` a pass, only for his open changes that moved or still have an open comment, at most 20 (about 1 point each) | - | - | ~0 to 130 | 0 |
| Issues and plans: `@me` and one issue list a pass | ~24 | 0 | ~24 | 0 |
| Worktree cleanup (hourly, one `gh pr list` per worktree) | ~20 | 0 | ~20 | 0 |
| Actions minutes (hourly) | 0 | ~4 | 0 | ~4 |
| Decisions files (story #247, after this table was measured): nothing on a day with no Catch up rows; else about 10 calls per repo, once a day | - | - | ~0 to 10 | 0 |
| Settings' GitHub line (while open) | 0 | ~12 | 0 | ~12 |
| Roundhouse total | ~3,000 to 3,700 | ~330 | ~600 to 650 | ~90 |
| Not Roundhouse: Claude sessions polling CI (`gh pr checks` every 30 s, `gh api .../check-runs` every 15 s) and Claude Code's own `gh pr view --json url` | ~170 to 200 | ~75 | same | same |

What changed:

- Stories: every repo's list and the order issue in ONE GraphQL query (aliases), and no blocker's own labels in a
  list (each was one more connection per blocker: 40 an issue). A blocker is known as a story from the stories read.
  The poll's pass went from 161 points in 7 calls to 21 in 1; a CLI read of every repo from 308 to 28.
- CI: each repo's runs are asked with the ETag of the last answer (`If-None-Match`); GitHub's 304 counts against no
  limit and the runs kept in `<state>/ci-watch-runs.json` are reused.
- Every GitHub caller waits while GitHub limits us (above).

Still worth doing elsewhere: Claude sessions wait on CI with `<claude-skills>/tools/ci-wait.sh <pr> [-R owner/repo]` (one `gh pr checks --watch --interval 120`, 45-minute cap, honours the limit file). They should not poll `gh pr checks` / check-runs every 15 to 30
seconds (the live merger already waits for them); that is the largest source left that is not Roundhouse's own.
