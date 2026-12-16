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
