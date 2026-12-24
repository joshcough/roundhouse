#!/bin/bash
# tools/light.sh <cmd...>   (plan item 8, docs/plans/2026-12-12-instructions-to-code.md; per-bridge slots: to-do #2304)
# Runs one heavy command (a test suite, a build) at low priority, holding one slot of a counting lock, so at most
# LIGHT_MAX heavy jobs of one bridge run at once. A Mac locked up on 2026-12-12 when a worker ran ~32 busy loops; every
# worker's test and build commands go through this:
#   tools/light.sh npm test
#   tools/light.sh node --test tests/todos.test.mjs
#   tools/light.sh swift build
# It waits its turn (stderr says who holds the slots), then runs the command under nice -n LIGHT_NICE with its own
# stdin, stdout and exit status.
# Never wrap a server or anything that runs until stopped (`make run`, `npm start`, `docker compose up`, a dev server):
# it would hold a slot all day and every other job would wait. A command that looks like one (a word serve, start, up
# or run-docker, `docker run`, `docker compose up`, or ending in `run`) gets a warning and runs without a slot.
#   LIGHT_MAX           heavy jobs at once (default 2)
#   LIGHT_SMALL_MAX     a second lane (to-do #2729): this many jobs that build no app and start no simulator run beside
#                       the LIGHT_MAX ones, in small.1 .. small.N, so a browser walk or a unit test never waits half an
#                       hour behind an iPad test. Default 0: one lane for everything, as before.
#   LIGHT_LANE          big or small: say which lane when the guess is wrong. The guess: big when the command, or the
#                       script it runs, names xcodebuild, simctl, sim-silent or gradle.
#   <lock folder>/limits   optional file, "max=3" and "small=4" on lines of their own: changes both limits while jobs
#                       wait (read again at every look); LIGHT_MAX and LIGHT_SMALL_MAX win over it.
#   LIGHT_NICE          nice level (default 15)
#   LIGHT_DIR           the lock folder: slot.1 .. slot.N, each a folder holding its job's pid. Default: <bridge state>/light
#                       when NR_HOOK_STATE names an existing folder (each bridge has its own slots, so two bridges on one
#                       Mac never wait on each other), else /tmp/light-<uid>
#   LIGHT_WAIT_SECS     give up waiting for a slot after this long (default 600): exit 75, the command never ran
#   LIGHT_POLL_SECS     how often a waiting job looks again (default 2)
#   LIGHT_REPORT_SECS   how often a waiting job says again who it waits on (default 120)
#   LIGHT_TIMEOUT_SECS  optional: kill the command (its whole process group) after this long running, exit 124. The
#                       wait for a slot does not count (pr-gate uses this for its per-step limit).
#   LIGHT_YIELD         1: this bridge gives way to others. Before taking a slot it waits while the machine is busy,
#                       naming the 3 busiest processes; after LIGHT_YIELD_SECS (default 600) it gives up, exit 75. Set
#                       it in the settings "env" of the profile whose work comes second. Busy on a Mac: the CPU cores in
#                       use this second (top) are above LIGHT_LOAD_MAX (default 85% of the cores). Not the load average:
#                       it stays high for minutes after the work ended, and counts waits that use no CPU. Elsewhere:
#                       the 1-minute load average above LIGHT_LOAD_MAX (default: the number of cores).
#   LIGHT_LOAD_CMD      optional: a shell command printing the number to compare (tests use it)
#   LIGHT_NOT_SERVER    1: take a slot even though the command looks like a server
# How a slot is held: this script takes slot.i (mkdir is atomic), writes its own pid, then EXECs the command, so the
# slot's pid is the command's own pid for as long as it runs. When it ends, however it ends (done, killed, kill -9), the
# pid is gone and the next job takes the slot over. Nothing to clean up, no trap that a kill -9 could skip.
# Nested calls (pr-gate's steps inside a light.sh job, or a script run by light.sh that calls it again) see LIGHT_HELD
# in the environment and run straight away: one job holds one slot, and a job never waits for its own slot.
# Exit: the command's status; 75 = waited too long (not run); 124 = LIGHT_TIMEOUT_SECS; 2 = usage.
set -u
[ $# -ge 1 ] || { echo "usage: light.sh <cmd...>" >&2; exit 2; }
if [ -n "${LIGHT_HELD:-}" ]; then exec "$@"; fi   # already inside a held slot (and already niced)

NICE="${LIGHT_NICE:-15}"; [ "$NICE" -ge 0 ] 2>/dev/null || NICE=15

# A server, or anything that runs until stopped: warn and run it without a slot. Words inside one argument count too
# (sh -c "make run").
looks_like_server() {
  local a w words=()
  set -f
  for a in "$@"; do for w in $a; do words+=("$w"); done; done
  set +f
  [ "${#words[@]}" -ge 1 ] || return 1
  case " ${words[*]} " in *" docker run "*|*" docker compose up "*|*" docker-compose up "*) return 0 ;; esac
  for w in "${words[@]:1}"; do case "$w" in serve|start|up|run-docker) return 0 ;; esac; done
  [ "${words[${#words[@]}-1]}" = run ]
}
if [ "${LIGHT_NOT_SERVER:-}" != 1 ] && looks_like_server "$@"; then
  echo "light.sh: this looks like a server or something that runs until stopped, so it takes no slot (do not wrap those in light.sh): $*" >&2
  exec nice -n "$NICE" "$@"
fi

if [ -n "${LIGHT_DIR:-}" ]; then DIR="$LIGHT_DIR"
elif [ -n "${NR_HOOK_STATE:-}" ] && [ -d "$NR_HOOK_STATE" ]; then DIR="$NR_HOOK_STATE/light"
else DIR="/tmp/light-$(id -u)"; fi
WAIT="${LIGHT_WAIT_SECS:-600}"; POLL="${LIGHT_POLL_SECS:-2}"; TO="${LIGHT_TIMEOUT_SECS:-}"
REPORT="${LIGHT_REPORT_SECS:-120}"; [ "$REPORT" -ge 1 ] 2>/dev/null || REPORT=120
mkdir -p "$DIR" 2>/dev/null || { echo "light.sh: cannot make $DIR" >&2; exit 2; }

# The lane: a job that builds an app or starts a simulator is big. Words inside one argument count, and so does the text of
# a script it runs (tools/test.sh names xcodebuild only inside).
is_big() {
  local a w
  case "${LIGHT_LANE:-}" in big) return 0 ;; small) return 1 ;; esac
  case " $* " in *xcodebuild*|*simctl*|*sim-silent*|*gradle*) return 0 ;; esac
  set -f
  for a in "$@"; do for w in $a; do
    case "$w" in *.sh|*.mjs|*.js|*.py|*.bash)
      if [ -f "$w" ] && grep -qE 'xcodebuild|simctl|sim-silent|gradlew' "$w" 2>/dev/null; then set +f; return 0; fi ;;
    esac
  done; done
  set +f
  return 1
}
limit_of() { sed -n "s/^$1=\([0-9][0-9]*\)[[:space:]]*$/\1/p" "$DIR/limits" 2>/dev/null | tail -1; }
BIG=1; is_big "$@" || BIG=0
lane() {   # sets MAX, NAME and KIND; called again at every look
  local small; small="${LIGHT_SMALL_MAX:-$(limit_of small)}"
  MAX="${LIGHT_MAX:-$(limit_of max)}"; NAME=slot; KIND=heavy
  if [ "$BIG" = 0 ] && [ "${small:-0}" -ge 1 ] 2>/dev/null; then MAX=$small; NAME=small; KIND=small; fi
  [ "${MAX:-2}" -ge 1 ] 2>/dev/null || MAX=2
  MAX="${MAX:-2}"
}
lane

# Yield: a bridge marked LIGHT_YIELD=1 waits while the machine is busy (someone else's work comes first).
# used_cores: the cores in use over one second. top's first sample is since boot, so the last one counts.
used_cores() {
  top -l 2 -n 0 -s 1 2>/dev/null | awk -v c="$(cores)" '
    /^CPU usage/ { for (i = 2; i <= NF; i++) if ($i ~ /^idle/) v = $(i - 1) }
    END { if (v == "") exit 1; sub(/%/, "", v); printf "%.1f\n", c * (100 - v) / 100 }'
}
load1() {
  if [ -n "${LIGHT_LOAD_CMD:-}" ]; then sh -c "$LIGHT_LOAD_CMD" 2>/dev/null
  elif [ "$(uname)" = Darwin ]; then used_cores
  elif [ -r /proc/loadavg ]; then cut -d' ' -f1 /proc/loadavg
  else sysctl -n vm.loadavg 2>/dev/null | tr -d '{}' | awk '{print $1}'; fi
}
cores() { sysctl -n hw.ncpu 2>/dev/null || getconf _NPROCESSORS_ONLN 2>/dev/null || echo 4; }
busiest() {
  ps -A -o pcpu= -o pid= -o comm= 2>/dev/null | sort -rn | head -3 |
    awk '{c=$1; p=$2; $1=""; $2=""; sub(/^ +/, ""); n=$0; sub(/.*\//, "", n); printf "  %s%% cpu  pid %s  %s\n", c, p, n}' >&2
}
if [ "${LIGHT_YIELD:-}" = 1 ]; then
  if [ "$(uname)" = Darwin ]; then LMAX=$(cores | awk '{ print $1 * 0.85 }'); else LMAX=$(cores); fi
  LMAX="${LIGHT_LOAD_MAX:-$LMAX}"; YWAIT="${LIGHT_YIELD_SECS:-600}"; ywaited=0; ynext=0
  while :; do
    l=$(load1); l="${l:-0}"
    awk -v l="$l" -v m="$LMAX" 'BEGIN { exit !(l + 0 > m + 0) }' || break
    if [ "$ywaited" -ge "$ynext" ]; then
      echo "light.sh: the machine is busy (load $l, limit $LMAX) and this bridge gives way; waiting. Busiest now:" >&2
      busiest; ynext=$((ynext + REPORT))
    fi
    if [ "$ywaited" -ge "$YWAIT" ]; then echo "light.sh: still busy after ${ywaited}s (load $l); not run: $*" >&2; exit 75; fi
    sleep "$POLL"; ywaited=$((ywaited + POLL))
  done
  [ "$ywaited" -gt 0 ] && echo "light.sh: load down to $l after ${ywaited}s; going on" >&2
fi

# A slot is stale when its pid is gone, or when it has had no pid for over a minute (its job died between mkdir and
# writing the pid).
stale() {
  local pid; pid=$(cat "$1/pid" 2>/dev/null || true)
  if [ -n "$pid" ]; then ! kill -0 "$pid" 2>/dev/null; return; fi
  [ -n "$(find "$1" -maxdepth 0 -mmin +1 2>/dev/null)" ]
}
take() { mkdir "$1" 2>/dev/null && echo $$ > "$1/pid"; }
holders() {
  local i pid cmd
  for i in $(seq 1 "$MAX"); do
    pid=$(cat "$DIR/$NAME.$i/pid" 2>/dev/null || true)
    [ -n "$pid" ] || { echo "  $NAME.$i: starting" >&2; continue; }
    cmd=$(ps -o command= -p "$pid" 2>/dev/null | cut -c1-160)
    echo "  $NAME.$i: pid $pid  ${cmd:-(gone)}" >&2
  done
}
SLOT="" waited=0 said=0 next=0
while :; do
  lane
  for i in $(seq 1 "$MAX"); do
    s="$DIR/$NAME.$i"
    if take "$s"; then SLOT=$s; break 2; fi
    # a stale slot is moved aside first (rename is atomic: of two waiters that both saw it stale, one wins), then taken
    if stale "$s" && mv "$s" "$s.gone.$$" 2>/dev/null; then rm -rf "$s.gone.$$"; if take "$s"; then SLOT=$s; break 2; fi; fi
  done
  if [ "$waited" -ge "$next" ]; then
    if [ "$said" = 0 ]; then echo "light.sh: $MAX $KIND jobs already running; waiting for a slot ($DIR). Held by:" >&2
    else echo "light.sh: still waiting after ${waited}s. Held by:" >&2; fi
    holders; said=1; next=$((next + REPORT))
  fi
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
