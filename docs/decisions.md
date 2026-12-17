# Decisions

Decisions made along the way that are worth knowing, one dated entry each. The bridge's decisions job
writes them here from its Catch up list; edit or remove an entry freely.

## 2026-12-17

### Decisions files: how entries are written (story #247)

- Worth knowing: how the bridge writes into your repos by itself
- Why: Catch up rows can go unread; each repo keeps its own record of them.
- What happened: entries are made through GitHub's API (no checkout), committed by the GitHub noreply address of the
  gh user (never a private address), batched into one PR per repo per day, and merged by the merge queue on green
  checks. A repo whose merges are by hand gets the PR but is never queued. Text the public word check refuses is held
  back, never cut or reworded. Company and work-host names live only in the user's `<state>/private-words.txt`.
- Link back: https://github.com/joshcough/roundhouse/issues/247
