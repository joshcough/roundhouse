# The live tooling must not do the wrong thing on its own (to-dos #2155, #2106, #2153)

## A. A dropped branch was merged (#2155)

`todo-ipad` (PR #450): its full suite failed at 20:44:33Z and dropped it from live; GitHub merged it at 20:46:00Z.

- live-merge did not do it. Its log has no line for #450, and its code (old and new) never merges a "trying" record or
  one that is gone. One small gap: a pass reads the records once at its start, so a branch dropped during the pass could
  still be merged.
- The merge queue did. `merge-queue.json` has #450 "merged" at 20:45:54Z. The reviewer's `--merge-signoff` puts a PR in
  the queue, and `tools/merge-queue.mjs` looked only at GitHub's checks, never at live's records.

Change: a failed full suite and `live.sh --drop` leave a mark in `.git/live/reds.json`; the merge queue asks
`tools/live-hold.mjs` right before it merges, and holds a branch that is trying, dropped, pulled, or recorded at another
head. Recording the branch again (`--try`, `--passed`) clears the mark. live-merge reads the record again right before
it merges.

## B. The loop runs old code (#2106)

`tools/own-code.mjs`: live-merge hashes its own file and everything it imports when it starts. At the end of a pass, when
the hash is different and stays the same for two seconds (an update is not half done), it exits 0 and launchd starts it
on the new code. The new process hashes the new files, so one change is one restart, and every process does a whole pass.

## C. A suite that failed because the Mac slept (#2153)

`tools/mac-sleep.mjs` reads `pmset -g log`. The suite failed and the Mac went to sleep during that run: write the rerun
down under the commit (`reds.json`), then run the suite once more. Failed again, no sleep, or no readable log: dropped.
