# One random red check must not take a change out of live (to-dos #2094, #2088)

On 2026-12-21 #440 (a flaky test) and #442 (an apt source down on GitHub's runner) went red once, passed a rerun of the
same commit, and #440 had to be put back into live by hand.

## What reacts to a red check

| Where | Today | Change |
|---|---|---|
| `tools/live-merge.mjs` mergePass | red: drop from live, to-do "PR #n failed on GitHub" | one rerun first; pulled only when red again; watched while out, put back when green |
| `tools/merge-queue.mjs` mergePass (the bridge's merge watcher) | red: row "CI red"; only a job with no runner is rerun | one rerun for any red Actions run |
| `tools/ci-watch.mjs` | "CI failed" row per red branch; skips branches in live | also skips a pulled branch and one in the merge queue, or they get a second to-do |
| `bridge/reports.mjs` | wakes on the queue's state "red" | none: the state stays "waiting" during the rerun |
| `tools/live.mjs` / `live.sh` | does not read checks | `--drop` by hand also ends the watch for a green |

## The rule (`tools/rerun-once.mjs`, shared by both loops)

1. Red at a commit, no rerun yet: when the run has ended (GitHub refuses a rerun before that), write the rerun down
   under that commit, then `gh run rerun <run> --failed`. Written first, so a restart in between never reruns twice.
2. While that rerun waits or runs: nothing happens. No attempt newer than the first within 10 minutes counts as red.
3. Red again, a refused call, or a check outside Actions (nothing to rerun): red for good at that commit.

Stored per commit: `<git common dir>/live/reds.json` for live, the entry's `rerun` in `merge-queue.json` for the queue.
A pulled change keeps its record there; checks green at the same commit put it back and close its to-do.

Jobs no runner ever took keep their own rule in live-merge (3 reruns, then every 30 minutes, never pulled).
