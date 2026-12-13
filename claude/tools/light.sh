#!/bin/bash
# tools/light.sh <cmd...>   (plan item 8, docs/plans/2026-12-12-instructions-to-code.md)
# Runs one heavy command (a test suite, a build) at low priority, holding one slot of a machine-wide counting lock, so
# at most LIGHT_MAX heavy jobs run on this Mac at once, whoever started them. A Mac locked up on 2026-12-12 when a
# worker ran ~32 busy loops; every worker's test and build commands go through this:
#   tools/light.sh npm test
#   tools/light.sh node --test tests/todos.test.mjs
#   tools/light.sh swift build
# It waits its turn (one line on stderr says so), then runs the command under nice -n LIGHT_NICE with its own stdin,
# stdout and exit status.
#   LIGHT_MAX           heavy jobs at once (default 2)
#   LIGHT_NICE          nice level (default 15)
#   LIGHT_DIR           the lock folder (default /tmp/light-<uid>): slot.1 .. slot.N, each a folder holding its job's pid
#   LIGHT_WAIT_SECS     give up after waiting this long (default 3600): exit 75, the command never ran
#   LIGHT_POLL_SECS     how often a waiting job looks again (default 2)
#   LIGHT_TIMEOUT_SECS  optional: kill the command (its whole process group) after this long running, exit 124. The
#                       wait for a slot does not count (pr-gate uses this for its per-step limit).
# How a slot is held: this script takes slot.i (mkdir is atomic), writes its own pid, then EXECs the command, so the
# slot's pid is the command's own pid for as long as it runs. When it ends, however it ends (done, killed, kill -9), the
# pid is gone and the next job takes the slot over. Nothing to clean up, no trap that a kill -9 could skip.
# Nested calls (pr-gate's steps inside a light.sh job, or a script run by light.sh that calls it again) see LIGHT_HELD
# in the environment and run straight away: one job holds one slot, and a job never waits for its own slot.
# Exit: the command's status; 75 = waited too long; 124 = LIGHT_TIMEOUT_SECS; 2 = usage.
set -u
[ $# -ge 1 ] || { echo "usage: light.sh <cmd...>" >&2; exit 2; }
if [ -n "${LIGHT_HELD:-}" ]; then exec "$@"; fi   # already inside a held slot (and already niced)

MAX="${LIGHT_MAX:-2}"; [ "$MAX" -ge 1 ] 2>/dev/null || MAX=2
NICE="${LIGHT_NICE:-15}"; [ "$NICE" -ge 0 ] 2>/dev/null || NICE=15
DIR="${LIGHT_DIR:-/tmp/light-$(id -u)}"
WAIT="${LIGHT_WAIT_SECS:-3600}"; POLL="${LIGHT_POLL_SECS:-2}"; TO="${LIGHT_TIMEOUT_SECS:-}"
mkdir -p "$DIR" 2>/dev/null || { echo "light.sh: cannot make $DIR" >&2; exit 2; }

# A slot is stale when its pid is gone, or when it has had no pid for over a minute (its job died between mkdir and
# writing the pid).
stale() {
  local pid; pid=$(cat "$1/pid" 2>/dev/null || true)
  if [ -n "$pid" ]; then ! kill -0 "$pid" 2>/dev/null; return; fi
  [ -n "$(find "$1" -maxdepth 0 -mmin +1 2>/dev/null)" ]
}
take() { mkdir "$1" 2>/dev/null && echo $$ > "$1/pid"; }
SLOT="" waited=0 said=0
while :; do
  for i in $(seq 1 "$MAX"); do
    s="$DIR/slot.$i"
    if take "$s"; then SLOT=$s; break 2; fi
    # a stale slot is moved aside first (rename is atomic: of two waiters that both saw it stale, one wins), then taken
    if stale "$s" && mv "$s" "$s.gone.$$" 2>/dev/null; then rm -rf "$s.gone.$$"; if take "$s"; then SLOT=$s; break 2; fi; fi
  done
  if [ "$said" = 0 ]; then echo "light.sh: $MAX heavy jobs already running on this Mac; waiting for a slot ($DIR)" >&2; said=1; fi
  if [ "$waited" -ge "$WAIT" ]; then echo "light.sh: no slot after ${waited}s; not run: $*" >&2; exit 75; fi
  sleep "$POLL"; waited=$((waited + POLL))
done
[ "$said" = 1 ] && echo "light.sh: got ${SLOT##*/} after ${waited}s" >&2

export LIGHT_HELD="$SLOT"
[ -z "$TO" ] && exec nice -n "$NICE" "$@"
# With a time limit: perl keeps this pid (the slot's) and runs the command in its own process group, killed whole at
# the limit (as tools/git-limit.sh gl_run); a TERM, INT or HUP to perl is passed on to that group.
exec nice -n "$NICE" perl -e '
  my $s = shift; my $pid = fork();
  if (!$pid) { setpgrp(0, 0); exec @ARGV or exit 127 }
  my $stop = sub { kill "TERM", -$pid; sleep 1; kill "KILL", -$pid; waitpid($pid, 0); exit $_[0] };
  $SIG{ALRM} = sub { print STDERR "light.sh: killed after ${s}s\n"; $stop->(124) };
  $SIG{TERM} = sub { $stop->(143) }; $SIG{INT} = sub { $stop->(130) }; $SIG{HUP} = sub { $stop->(129) };
  alarm $s; waitpid($pid, 0); alarm 0;
  exit($? & 127 ? 128 + ($? & 127) : $? >> 8)' "$TO" "$@"
