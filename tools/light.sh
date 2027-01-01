#!/bin/bash
# tools/light.sh <cmd...>   (plan item 8, docs/plans/2026-12-12-instructions-to-code.md; per-bridge slots: to-do #2304)
# tools/light.sh --status   lists the slots and the line (below)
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
#
# The line: jobs are served in the order they came, each lane its own line (<lock folder>/queue, one ticket per waiting
# job). A job waits as long as it takes, and its number in line is the time it FIRST asked, whatever happens after that:
#   - it gives way (CPU, memory), any number of times: its ticket stays where it is
#   - it is stopped, or killed outright (low memory, a restart of the Mac or of whoever started it): the same command from
#     the same folder gets the number back when it asks again, for 12 hours (queue/place.<command>.<number>). Its ticket
#     names that place, so the next job that finds the waiter dead keeps the number for it
#   - a ps that gives no answer (a Mac short of memory) never counts as "that waiter is gone"
#   A caller with its own time limit (a tool call that is cut off after 10 minutes) sets LIGHT_WAIT_SECS below that limit,
#   for example LIGHT_WAIT_SECS=540, gets exit 75 ("not run"), and calls again in the same words from the same folder:
#   it has its place again. Meanwhile nobody waits for it. In the background: set nothing.
# The records (bridge/processes.mjs reads them): <lock folder>/jobs/<number>-<pid>, one per job that waits or runs, and per
# server started without a slot: its pid with its start time, process group, folder, command, when it asked and began, and
# whose it is (ROUNDHOUSE_AGENT_ID, the session, the processes that called it, the record it runs under). The cleanup
# watcher (tools/watch-processes.mjs) removes the record of a job that is over.
#   LIGHT_WAIT_SECS     optional: give up waiting after this long, exit 75, the command never ran (default: no limit)
#   LIGHT_MAX           heavy jobs at once (default 2)
#   LIGHT_SMALL_MAX     a second lane (to-do #2729): this many jobs that build no app and start no simulator run beside
#                       the LIGHT_MAX ones, in small.1 .. small.N, so a browser walk or a unit test never waits half an
#                       hour behind an iPad test. Default 0: one lane for everything, as before.
#   LIGHT_LANE          big or small: say which lane when the guess is wrong. The guess: big when the command, the script
#                       it runs, or a shell script that one calls (two levels down), names xcodebuild, simctl, sim-silent
#                       or gradle outside a comment.
#   <lock folder>/limits   optional file, one "name=number" a line, read again at every look, so it works while jobs wait:
#                       max, small (LIGHT_MAX and LIGHT_SMALL_MAX win), cpu, swap_free_mb, compressor_mb (the brake),
#                       battery, battery_small (the charger)
#   LIGHT_NICE          nice level (default 15)
#   LIGHT_DIR           the lock folder: slot.1 .. slot.N, each a folder holding its job's pid. Default: <bridge state>/light
#                       when NR_HOOK_STATE names an existing folder (each bridge has its own slots, so two bridges on one
#                       Mac never wait on each other), else /tmp/light-<uid>
#   LIGHT_POLL_SECS     how often a waiting job looks again (default 2)
#   LIGHT_REPORT_SECS   how often a waiting job says again what it waits for (default 120)
#   LIGHT_TIMEOUT_SECS  optional: kill the command (its whole process group) after this long running, exit 124. The
#                       wait for a slot does not count (pr-gate uses this for its per-step limit).
#   LIGHT_SILENT_SECS   optional: end the command (its own process group only), exit 124, when it printed nothing for this
#                       long: a frozen simulator test holds its slot for ever otherwise. Off by default; use 600 for
#                       simulator tests. Only what the command itself prints counts: a script that sends its output to a
#                       log of its own looks silent. The command sees a pipe, not a file or terminal.
#   LIGHT_NOT_SERVER    1: take a slot even though the command looks like a server
#
# The brake, only for a bridge marked LIGHT_YIELD=1 (set it in the settings "env" of the profile whose work comes second):
# the first job in line does not take a free slot while the machine is short of
#   CPU      on a Mac the cores in use, the average of three one-second samples (top), are above LIGHT_LOAD_MAX (default
#            85% of the cores; "cpu=<percent>" in the limits file). Not the load average: it stays high for minutes after
#            the work ended, and counts waits that use no CPU. Elsewhere: the 1-minute load average above LIGHT_LOAD_MAX
#            (default: the number of cores).
#   memory   big jobs on a Mac only, and only while another job of the lane runs: macOS says memory pressure is critical
#            (sysctl kern.memorystatus_vm_pressure_level is 4), or the compressor holds more than compressor_mb (default
#            30% of the memory; 0 turns it off). The compressor is looked at too because the level can still say "normal"
#            on a Mac that thrashes. Free swap is not looked at: macOS adds swap as it goes, so little free swap says
#            nothing. swap_free_mb, the setting of that old check: 0 turns the pressure check off, any other number is ignored.
# It says which of the two it waits for. It never waits for ever: once a job has waited LIGHT_YIELD_SECS (default 300, the
# time in line counts) it runs anyway if no other job of its lane runs, so there is always one going. A number above 300
# counts as 300: the first in line holds up everyone behind it, so it cannot choose to be more patient than that.
#   LIGHT_LOAD_CMD      optional: a shell command printing the number to compare, run three times (tests use it)
#   LIGHT_MEM_CMD       optional: a shell command printing "<pressure level> <compressor in MB>" (tests use it)
#
# The charger, for every bridge: builds and whole suites empty a laptop's battery within the hour, and then all work stops.
#   off the charger   a new heavy job waits while the battery is below battery (default 40) percent, every other job while
#                     it is below battery_small (default 15)
#   on the charger    everything runs; only when the battery does not fill all the same (a weak charger) and is below
#                     battery_small, heavy jobs wait
# "battery=40" and "battery_small=15" are lines in the limits file; battery=0 turns all of this off, battery_small=0 only
# the lower limit. Heavy here: a big job, or one whose words name a whole suite or a package build (npm test, npm run build,
# swift test, swift build, cargo, test-clean-home.sh); LIGHT_LANE wins over the guess. What runs goes on. A job that waits
# here keeps its number, lets the jobs pass that may run, and goes on by itself, in the old order. It waits like one that
# waits for a slot: no time limit but LIGHT_WAIT_SECS (then exit 75). It never goes on "alone". No battery, no pmset (Linux)
# or a pmset that fails or hangs: nothing waits.
#   LIGHT_BATTERY_SECS  how often a waiting job looks at the battery (default 20, at most 30)
#   LIGHT_BATTERY_CMD   optional: a shell command printing what `pmset -g batt` prints (tests use it; "true": no battery)
#
# --status: each slot with its job, the minutes held, the CPU seconds it used in a short sample (LIGHT_SAMPLE_SECS, default
# 3) and how long ago its output last grew, when that can be known (its output, or a child's, goes to a file, or it runs
# with LIGHT_SILENT_SECS); then the line, in order, with why each job waits. "looks frozen" = no output for
# 10 minutes (LIGHT_FROZEN_SECS) and almost no CPU. It changes nothing and stops nothing. A simulator's own processes are not the job's, so their CPU is not counted.
#
# How a slot is held: this script takes slot.i (mkdir is atomic), writes its own pid, then EXECs the command, so the
# slot's pid is the command's own pid for as long as it runs. When it ends, however it ends (done, killed, kill -9), the
# pid is gone and the next job takes the slot over. Nothing to clean up, no trap that a kill -9 could skip.
# Nested calls (pr-gate's steps inside a light.sh job, or a script run by light.sh that calls it again) see LIGHT_HELD
# in the environment and run straight away: one job holds one slot, and a job never waits for its own slot.
# Exit: the command's status; 75 = waited too long (not run); 124 = LIGHT_TIMEOUT_SECS or LIGHT_SILENT_SECS; 2 = usage.
set -u
[ $# -ge 1 ] || { echo "usage: light.sh <cmd...> | --status" >&2; exit 2; }
if [ "$1" != --status ] && [ -n "${LIGHT_HELD:-}" ]; then exec "$@"; fi   # already inside a held slot (and already niced)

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
if [ -n "${LIGHT_DIR:-}" ]; then DIR="$LIGHT_DIR"
elif [ -n "${NR_HOOK_STATE:-}" ] && [ -d "$NR_HOOK_STATE" ]; then DIR="$NR_HOOK_STATE/light"
else DIR="/tmp/light-$(id -u)"; fi

# ---- the record of this job (see the head). Written whole, then moved into place; never a reason not to run.
RID="" CAME="" SIZE="" CHAIN=""
JOB=$(printf '%s' "$*" | tr '\n\t' '  ' | cut -c1-300)
callers() {   # the processes that called this one, nearest first: "chain=<pid> <command>"
  ps -A -ww -o pid= -o ppid= -o command= 2>/dev/null | awk -v p="$PPID" '
    { pid = $1; up[pid] = $2; sub(/^ *[0-9]+ +[0-9]+ +/, ""); say[pid] = substr($0, 1, 20000) }
    END { while (p > 1 && (p in up) && n++ < 20) { print "chain=" p " " say[p]; p = up[p] } }'
}
record() {   # $1 = waiting, running or server; $2 = its slot
  mkdir -p "$DIR/jobs" 2>/dev/null || return 0
  [ -n "$CHAIN" ] || CHAIN=$(callers)
  { printf 'state=%s\npid=%s\nstart=%s\npgid=%s\nasked=%s\nlane=%s\nslot=%s\ncwd=%s\ncmd=%s\nagent=%s\nsession=%s\nparent=%s\n' "$1" $$ "$(LC_ALL=C TZ=UTC0 ps -o lstart= -p $$ 2>/dev/null)" \
      "$(ps -o pgid= -p $$ 2>/dev/null | tr -d ' ')" "$CAME" "$SIZE" "${2:-}" "${PWD//$'\n'/ }" "$JOB" "${ROUNDHOUSE_AGENT_ID:-}" "${CLAUDE_CODE_SESSION_ID:-}" "${ROUNDHOUSE_JOB_ID:-}"
    [ "$1" = waiting ] || printf 'began=%s\n' "$(date +%s)"
    printf '%s\n' "$CHAIN"; } > "$DIR/jobs/.new.$$" 2>/dev/null && mv -f "$DIR/jobs/.new.$$" "$DIR/jobs/$RID" 2>/dev/null
  return 0
}
now_us() {   # the time in microseconds; the shell's own clock when perl cannot start
  local t; t=$(perl -MTime::HiRes=time -e 'printf "%d", time * 1e6' 2>/dev/null)
  while case "$t" in ""|*[!0-9]*) true ;; *) false ;; esac; do t=$(date +%s 2>/dev/null) && [ -n "$t" ] && t="${t}000000" || sleep 1; done
  printf '%s' "$t"
}

if [ "$1" != --status ] && [ "${LIGHT_NOT_SERVER:-}" != 1 ] && looks_like_server "$@"; then
  echo "light.sh: this looks like a server or something that runs until stopped, so it takes no slot (do not wrap those in light.sh): $*" >&2
  umask 077; CAME=$(now_us); RID="$CAME-$$"; record server; export ROUNDHOUSE_JOB_ID="$RID"
  exec nice -n "$NICE" "$@"
fi

if [ "$1" = --status ]; then
  exec perl - "$DIR" "${LIGHT_SAMPLE_SECS:-3}" "${LIGHT_FROZEN_SECS:-600}" <<'STATUS'
  use strict; my ($dir, $sample, $frozen) = @ARGV; my $now = time;
  sub text { open(my $f, "<", $_[0]) or return ""; local $/; my $t = <$f>; $t = "" unless defined $t; $t =~ s/\s+/ /g; $t =~ s/^ | $//g; $t }
  sub snap {   # pid => [parent, CPU seconds]
    my %p;
    for (`ps -A -o pid= -o ppid= -o time= 2>/dev/null`) {
      my ($pid, $pp, $t) = split; next unless defined $t;
      my $s = 0; my $d = $t =~ s/^(\d+)-// ? $1 : 0; $s = $s * 60 + $_ for split /:/, $t; $p{$pid} = [$pp, $s + 86400 * $d];
    }
    \%p }
  sub family { my ($all, $root) = @_; my %kids; push @{$kids{$all->{$_}[0]}}, $_ for keys %$all;
    my (@out, %seen); my @todo = ($root); while (defined(my $x = shift @todo)) { next if $seen{$x}++; push @out, $x; push @todo, @{$kids{$x} || []} } @out }
  sub grew {   # when a file that one of these pids has as its stdout or stderr last changed; undef = no such file
    my @files;
    if (-d "/proc/$$/fd") { for my $p (@_) { push @files, grep { defined } readlink("/proc/$p/fd/$_") for 1, 2 } }
    else { my $reg = 0; for (`lsof -w -a -p @{[join ",", @_]} -d 1,2 -F tn 2>/dev/null`) { chomp; if (/^t(.*)/) { $reg = $1 eq "REG" } elsif (/^n(.*)/ && $reg) { push @files, $1 } } }
    my $last; for (@files) { next unless -f $_; my $m = (stat _)[9]; $last = $m if !defined $last || $m > $last } $last }
  my @slots = sort { my ($x, $i) = $a =~ /(\w+)\.(\d+)$/; my ($y, $j) = $b =~ /(\w+)\.(\d+)$/; $x cmp $y || $i <=> $j }
    grep { m{/(slot|small)\.\d+$} } glob("\Q$dir\E/*.*");
  my $one = snap(); select(undef, undef, undef, $sample) if @slots; my $two = @slots ? snap() : {};
  print "no job holds a slot ($dir)\n" unless @slots;
  for my $s (@slots) {
    my ($name) = $s =~ m{([^/]+)$}; my $pid = text("$s/pid");
    unless ($pid =~ /^\d+$/ && $two->{$pid}) { print "$name  ", ($pid eq "" ? "starting" : "pid $pid has ended; the next job takes it over"), "\n"; next }
    my $held = $now - (stat "$s/pid")[9]; my @fam = family($two, $pid); my $cpu = 0;
    for (@fam) { my $d = $two->{$_}[1] - ($one->{$_} ? $one->{$_}[1] : 0); $cpu += $d if $d > 0 }
    my $out = -e "$s/out" ? (stat _)[9] : grew(@fam);
    my $quiet = defined $out ? $now - $out : undef; $quiet = $held if defined $quiet && $quiet > $held; $quiet = 0 if defined $quiet && $quiet < 0;
    my $job = text("$s/cmd"); if ($job eq "") { $job = `ps -o command= -p $pid 2>/dev/null`; $job =~ s/\s+/ /g }
    printf "%s  pid %d  held %d min  cpu %.1f s in %s s  output %s%s\n    %s\n", $name, $pid, $held / 60, $cpu, $sample,
      (defined $quiet ? "$quiet s ago" : "not known"), (defined $quiet && $quiet >= $frozen && $cpu < 0.05 * $sample ? "  looks frozen" : ""), substr($job, 0, 200);
  }
  my $n = 0;
  for my $t (sort glob("\Q$dir\E/queue/*-*-*")) {
    my ($us, $lane, $pid) = $t =~ m{/(\d+)-(big|small)-(\d+)$} or next; next unless kill(0, $pid) || $!{EPERM};
    print "waiting, first come first served:\n" unless $n++;
    my ($job, $why) = ("", ""); if (open(my $f, "<", $t)) { ($job, $why) = map { defined $_ ? $_ : "" } (<$f>)[0, 1]; chomp($job, $why) }
    printf "  %d. %s  pid %d  %d min  %s\n", $n, $lane, $pid, ($now - $us / 1e6) / 60, substr($job, 0, 200);
    print "     why: $why\n" if $why ne "";
  }
STATUS
fi

WAIT="${LIGHT_WAIT_SECS:-}"; [ "${WAIT:-x}" -ge 0 ] 2>/dev/null || WAIT=""
POLL="${LIGHT_POLL_SECS:-2}"; [ "$POLL" -ge 1 ] 2>/dev/null || POLL=2; TO="${LIGHT_TIMEOUT_SECS:-}"; SILENT="${LIGHT_SILENT_SECS:-}"
REPORT="${LIGHT_REPORT_SECS:-120}"; [ "$REPORT" -ge 1 ] 2>/dev/null || REPORT=120
Q="$DIR/queue"
mkdir -p "$Q" 2>/dev/null || { echo "light.sh: cannot make $DIR" >&2; exit 2; }

# The lane: a job that builds an app or starts a simulator is big. Words inside one argument count, and so does the text of
# a script it runs (tools/test.sh names xcodebuild only inside) and of the shell scripts called from there: a wrapper around
# test.sh is as big as test.sh. Comments do not count, and neither does this script (a wrapper that calls light.sh itself).
HEAVY='xcodebuild|simctl|sim-silent|gradlew'
names_heavy() {   # $1 = a script, $2 = how many more levels to look through
  local f="$1" depth="$2" here t d dirs names
  case " $LOOKED " in *" $f "*) return 1 ;; esac; LOOKED="$LOOKED $f"
  [ "${f##*/}" = light.sh ] && return 1
  grep -vE '^[[:space:]]*(#|//)' "$f" 2>/dev/null | grep -qE "$HEAVY" && return 0
  [ "$depth" -gt 0 ] || return 1
  case "$f" in *.sh|*.bash) ;; *) return 1 ;; esac   # a .mjs names scripts for many other reasons
  here=$(cd "$(dirname "$f")" 2>/dev/null && pwd) || return 1
  # where a relative name may live: beside the script, its repo's root, here, and any folder the script goes to
  dirs=$(printf '%s\n' "$here" "${here%/*}" "$PWD"; grep -oE '(^|[^[:alnum:]_])cd +"?/[^";&| ]+' "$f" 2>/dev/null | sed 's/^[^/]*//')
  names=$(grep -vE '^[[:space:]]*#' "$f" 2>/dev/null | tr "\"'\`=;&|<>()" ' ' | tr -s '[:space:]' '\n' | grep -E '\.(sh|bash)$' | sort -u | head -40)
  while IFS= read -r t; do
    [ -n "$t" ] || continue
    if [ "${t:0:1}" = / ] && [ -f "$t" ]; then names_heavy "$t" $((depth - 1)) && return 0; continue; fi
    case "$t" in /*|*\$*/*) t="${t#*/}" ;; ./*) t="${t#./}" ;; esac   # "$ROOT/tools/x.sh", "$HERE"/x.sh, $(dirname "$0")/x.sh
    while IFS= read -r d; do
      if [ -n "$d" ] && [ -f "$d/$t" ]; then names_heavy "$d/$t" $((depth - 1)) && return 0; break; fi
    done <<< "$dirs"
  done <<< "$names"
  return 1
}
is_big() {
  local a w; LOOKED=""
  case "${LIGHT_LANE:-}" in big) return 0 ;; small) return 1 ;; esac
  case " $* " in *xcodebuild*|*simctl*|*sim-silent*|*gradle*) return 0 ;; esac
  set -f
  for a in "$@"; do for w in $a; do
    case "$w" in *.sh|*.mjs|*.js|*.py|*.bash)
      if [ -f "$w" ] && names_heavy "$w" 2; then set +f; return 0; fi ;;
    esac
  done; done
  set +f
  return 1
}
limit_of() { sed -n "s/^$1=\([0-9][0-9]*\)[[:space:]]*$/\1/p" "$DIR/limits" 2>/dev/null | tail -1; }
SIZE=big; is_big "$@" || SIZE=small
lane() {   # sets MAX, NAME, KIND and LINE (which tickets stand in my line); called again at every look
  local small; small="${LIGHT_SMALL_MAX:-$(limit_of small)}"
  MAX="${LIGHT_MAX:-$(limit_of max)}"; NAME=slot; KIND=heavy; LINE="*"
  if [ "${small:-0}" -ge 1 ] 2>/dev/null; then
    LINE=$SIZE
    if [ "$SIZE" = small ]; then MAX=$small; NAME=small; KIND=small; fi
  fi
  [ "${MAX:-2}" -ge 1 ] 2>/dev/null || MAX=2
  MAX="${MAX:-2}"
}

# ---- the brake: ok to start one more? Sets WHY when not.
# used_cores: the cores in use, the average of three one-second samples. top's first sample is since boot: left out.
used_cores() {
  top -l 4 -n 0 -s 1 2>/dev/null | awk -v c="$(cores)" '
    /^CPU usage/ { for (i = 2; i <= NF; i++) if ($i ~ /^idle/) { v = $(i - 1); sub(/%/, "", v); if (n++) sum += v } }
    END { if (n < 2) exit 1; printf "%.1f\n", c * (100 - sum / (n - 1)) / 100 }'
}
load1() {
  if [ -n "${LIGHT_LOAD_CMD:-}" ]; then for _ in 1 2 3; do sh -c "$LIGHT_LOAD_CMD" 2>/dev/null; done | awk '{ s += $1; n++ } END { if (n) printf "%.4g\n", s / n }'
  elif [ "$(uname)" = Darwin ]; then used_cores
  elif [ -r /proc/loadavg ]; then cut -d' ' -f1 /proc/loadavg
  else sysctl -n vm.loadavg 2>/dev/null | tr -d '{}' | awk '{print $1}'; fi
}
cores() { sysctl -n hw.ncpu 2>/dev/null || getconf _NPROCESSORS_ONLN 2>/dev/null || echo 4; }
busiest() {
  ps -A -o pcpu= -o pid= -o comm= 2>/dev/null | sort -rn | head -3 |
    awk '{c=$1; p=$2; $1=""; $2=""; sub(/^ +/, ""); n=$0; sub(/.*\//, "", n); printf "  %s%% cpu  pid %s  %s\n", c, p, n}' >&2
}
memory() {   # "<pressure level> <compressor in MB>"; 0 for what cannot be read, which holds nothing back
  if [ -n "${LIGHT_MEM_CMD:-}" ]; then sh -c "$LIGHT_MEM_CMD" 2>/dev/null
  elif [ "$(uname)" = Darwin ]; then
    { echo "level $(sysctl -n kern.memorystatus_vm_pressure_level 2>/dev/null)"; vm_stat 2>/dev/null; } | awk '
      /^level/ { l = $2 }
      /page size of/ { for (i = 1; i < NF; i++) if ($i == "of") page = $(i + 1) }
      /occupied by compressor/ { c = $NF * page / 1048576 }
      END { printf "%d %d\n", l, c }'
  fi
}
brake() {   # 0 = busy, with BUSY (cpu or memory) and WHY
  local l max pct m level comp cmax
  running   # counted again: the job before me in line may have started since
  if [ "$SIZE" = big ] && [ "$RUNNING" -gt 0 ]; then   # with no other job running, memory never holds one back
    m=$(memory); read -r level comp <<< "$m"
    if [ "${level:-0}" -ge 4 ] 2>/dev/null && ! [ "$(limit_of swap_free_mb)" -eq 0 ] 2>/dev/null; then BUSY=memory; WHY="macOS says memory pressure is critical, level $level"; return 0; fi
    cmax=$(limit_of compressor_mb); [ -n "$cmax" ] || cmax=$(sysctl -n hw.memsize 2>/dev/null | awk '{ printf "%d", $1 * 0.3 / 1048576 }')
    if [ "${cmax:-0}" -gt 0 ] && [ "${comp:-0}" -gt "$cmax" ] 2>/dev/null; then BUSY=memory; WHY="the compressor holds $comp MB, limit $cmax"; return 0; fi
  fi
  pct=$(limit_of cpu)
  if [ -n "${LIGHT_LOAD_MAX:-}" ]; then max=$LIGHT_LOAD_MAX
  elif [ "$(uname)" = Darwin ]; then max=$(cores | awk -v p="${pct:-85}" '{ print $1 * p / 100 }')
  else max=$(cores | awk -v p="${pct:-100}" '{ print $1 * p / 100 }'); fi
  l=$(load1); l="${l:-0}"
  awk -v l="$l" -v m="$max" 'BEGIN { exit !(l + 0 > m + 0) }' || return 1
  BUSY=cpu; WHY="load $l, limit $max"; return 0
}

# ---- the charger (see the head)
BSECS="${LIGHT_BATTERY_SECS:-20}"; { [ "$BSECS" -ge 1 ] && [ "$BSECS" -le 30 ]; } 2>/dev/null || BSECS=20
WEIGHT=light
case "${LIGHT_LANE:-}:$SIZE" in
  *:big) WEIGHT=heavy ;;
  small:*) ;;
  *) printf ' %s ' "$JOB" | grep -qE '[^[:alnum:]_-](npm (run )?(test|build)|npm t|swift (test|build)|cargo (test|build)|(bash |sh |[^ ]*/)?test-clean-home\.sh)[^[:alnum:]_:.-]' && WEIGHT=heavy ;;
esac
PCT="" AC=0 FILLS=0 looked=""
battery() {   # PCT (empty: no battery, or no answer), AC and FILLS. $1 = now: look again even when the last look is fresh
  local out
  [ "${1:-}" = now ] || [ -z "$looked" ] || [ $((SECONDS - looked)) -ge "$BSECS" ] || return 0
  looked=$SECONDS; PCT="" AC=0 FILLS=0
  [ "$(limit_of battery)" -eq 0 ] 2>/dev/null && return 0
  out=$(perl -e 'alarm 5; exec @ARGV' sh -c "exec ${LIGHT_BATTERY_CMD:-pmset -g batt}" 2>/dev/null) || return 0
  read -r PCT AC FILLS <<< "$(printf '%s\n' "$out" | awk '
    /drawing from .AC Power/ || /AC attached/ { ac = 1 }
    /InternalBattery/ && !/present: false/ && match($0, /[0-9]+%/) { pct = substr($0, RSTART, RLENGTH - 1); fills = /; *(charging|charged|finishing charge)/ }
    END { if (pct != "") print pct, ac + 0, fills + 0 }')"
}
holds() {   # does the battery hold back a job of this weight (heavy or light) now? Sets WHY.
  local high low
  [ -n "$PCT" ] || return 1
  high=$(limit_of battery); high=${high:-40}; low=$(limit_of battery_small); low=${low:-15}
  if [ "$AC" = 1 ]; then
    [ "$1" = heavy ] && [ "$FILLS" = 0 ] && [ "$PCT" -lt "$low" ] || return 1
    WHY="the Mac is on the charger but its battery does not fill, at $PCT%; heavy jobs wait until it fills or has $low%"
  elif [ "$1" = light ]; then
    [ "$PCT" -lt "$low" ] || return 1
    WHY="the Mac is off the charger, its battery at $PCT%; all jobs wait for the charger or $low%"
  else
    [ "$PCT" -lt "$high" ] || return 1
    WHY="the Mac is off the charger, its battery at $PCT%; heavy jobs wait for the charger or $high%"
  fi
}

# ---- the slots
# When a process started, so that a pid used again by another program does not look like the old job. Mac only: elsewhere
# the answer can move by a second.
started() { [ "$(uname)" = Darwin ] && LC_ALL=C TZ=UTC0 ps -o lstart= -p "$1" 2>/dev/null; }
# A slot is stale when its pid is gone (or is another process now), or when it has had no pid for over a minute (its job
# died between mkdir and writing the pid).
stale() {
  local pid was is; pid=$(cat "$1/pid" 2>/dev/null || true)
  if [ -z "$pid" ]; then [ -n "$(find "$1" -maxdepth 0 -mmin +1 2>/dev/null)" ]; return; fi
  kill -0 "$pid" 2>/dev/null || return 0
  was=$(cat "$1/start" 2>/dev/null || true); [ -n "$was" ] || return 1
  is=$(started "$pid"); [ -n "$is" ] && [ "$is" != "$was" ]
}
take() {
  mkdir "$1" 2>/dev/null || return 1
  started $$ > "$1/start"; printf '%s' "$JOB" > "$1/cmd"; echo $$ > "$1/pid"
}
RUNNING=0
running() {   # RUNNING = how many jobs of my lane run (a slot above a limit that was lowered counts); clears stale slots
  local s; RUNNING=0
  for s in "$DIR/$NAME".*; do
    case "${s#"$DIR/$NAME."}" in *[!0-9]*) continue ;; esac
    [ -d "$s" ] || continue
    # a stale slot is moved aside first (rename is atomic: of two waiters that both saw it stale, one wins); if a new job
    # took it over since I looked, it is moved back
    if ! stale "$s"; then RUNNING=$((RUNNING + 1))
    elif mv "$s" "$s.gone.$$" 2>/dev/null; then
      if stale "$s.gone.$$"; then rm -rf "$s.gone.$$"; else mv "$s.gone.$$" "$s"; RUNNING=$((RUNNING + 1)); fi
    fi
  done
}
holders() {
  local s pid cmd
  for s in "$DIR/$NAME".*; do
    case "${s#"$DIR/$NAME."}" in *[!0-9]*) continue ;; esac
    [ -d "$s" ] || continue
    pid=$(cat "$s/pid" 2>/dev/null || true)
    [ -n "$pid" ] || { echo "  ${s##*/}: starting" >&2; continue; }
    cmd=$(cut -c1-160 "$s/cmd" 2>/dev/null); [ -n "$cmd" ] || cmd=$(ps -o command= -p "$pid" 2>/dev/null | cut -c1-160)
    echo "  ${s##*/}: pid $pid  ${cmd:-(gone)}" >&2
  done
}

# ---- the line: queue/<microseconds of arrival>-<big|small>-<pid>, the job's command inside
KEY=$(printf '%s\0' "$PWD" "$@" | cksum | tr ' ' '.')   # what is asked: this command from this folder
# The number this command had when it last left the line without running: the oldest one, when it asked more than once.
# A waiter that was killed and that nobody has looked at since still has its ticket there: ahead turns it into a place.
gone() {   # $1 = a ticket, $2 = its pid, $3 = its start time. Only when that is sure: ps may have no answer.
  local is
  kill -0 "$2" 2>/dev/null || return 0
  if [ -n "$3" ] && read -r is <<< "$(started "$2")" && [ -n "$is" ]; then [ "$is" != "$3" ]; return; fi
  is=$(ps -o command= -p "$2" 2>/dev/null)
  case "$is" in ""|*light.sh*) return 1 ;; esac
}
sweep() {   # $1 = a ticket: gone from the line when its waiter is; its number is kept for the same command
  local t="$1" key="" was="" name came
  { read -r _; read -r _; read -r key; read -r was; } < "$t" 2>/dev/null
  name="${t##*/}"; came="${name%%-*}"
  gone "$t" "${t##*-}" "$was" || return 1
  if [ -n "$key" ]; then mv -f "$t" "$Q/place.$key.$came" 2>/dev/null && touch "$Q/place.$key.$came"; else rm -f "$t"; fi
  return 0
}
for t in "$Q"/*-*-*; do [ -f "$t" ] && sweep "$t"; done
find "$Q" -name 'place.*' -mmin +720 -delete 2>/dev/null; find "$Q" -name 'kept.*' -mmin +10 -delete 2>/dev/null
find "$DIR/jobs" -type f -mtime +7 -delete 2>/dev/null
NOTE="" TICKET="" ME=$(started $$)
ticket() { printf '%s\n%s\n%s\n%s\n%s\n' "$JOB" "$NOTE" "$KEY" "$ME" "$WEIGHT" > "$Q/.new.$$" && mv -f "$Q/.new.$$" "$TICKET"; }   # the job, why it waits (for --status), its place's name, its start time, its weight (the charger)
leave() {   # not run: the same command called again keeps its place
  [ -n "$TICKET" ] || return 0
  printf '%s\n\n%s\n' "$JOB" "$KEY" > "$Q/place.$KEY.$CAME"; rm -f "$TICKET" "$DIR/jobs/$RID"
}
trap 'leave; exit 143' TERM; trap 'leave; exit 130' INT; trap 'leave; exit 129' HUP
# The place becomes the ticket in one step, so a kill at any moment leaves one of the two.
for t in "$Q/place.$KEY".* "$Q/kept.$KEY"; do   # kept.*: an older light.sh's way to write the same
  [ -f "$t" ] || continue
  case "$t" in */kept.*) read -r CAME < "$t" ;; *) CAME="${t##*.}" ;; esac
  case "$CAME" in ""|*[!0-9]*) CAME=""; continue ;; esac
  TICKET="$Q/$CAME-$SIZE-$$"
  mv "$t" "$TICKET" 2>/dev/null && break
  CAME="" TICKET=""
done
[ -n "$CAME" ] || CAME=$(now_us)
TICKET="$Q/$CAME-$SIZE-$$"; RID="$CAME-$$"
ticket
CHAIN=$(callers); ( umask 077; record waiting )
ahead() {   # how many wait before me in my line, without those that the battery holds back. $1 = stop counting there
  local t n=0 held="" w
  holds heavy && held=heavy; holds light && held="$held light"
  for t in "$Q"/*-$LINE-*; do
    [ -f "$t" ] || continue
    [[ "$t" < "$TICKET" ]] || break
    sweep "$t" && continue
    if [ -n "$held" ]; then
      w=""; { read -r _; read -r _; read -r _; read -r _; read -r w; } < "$t" 2>/dev/null
      [ -n "$w" ] || case "$t" in *-big-*) w=heavy ;; *) w=light ;; esac   # an older light.sh's ticket
      case " $held " in *" $w "*) continue ;; esac
    fi
    n=$((n + 1)); [ "$n" -ge "$1" ] && break
  done
  echo "$n"
}

SECONDS=0; said="" next=0 braked=0 BUSY="" WHY=""
came_s=$((CAME / 1000000)); now_s=$(date +%s); before=$((now_s - came_s)); [ "$before" -ge 0 ] || before=0   # waited in an earlier call
YWAIT="${LIGHT_YIELD_SECS:-300}"; { [ "$YWAIT" -ge 0 ] && [ "$YWAIT" -le 300 ]; } 2>/dev/null || YWAIT=300   # see the header: never above 300
while :; do
  lane; running; state=""
  [ -e "$TICKET" ] || ticket
  battery
  if holds "$WEIGHT"; then state=battery
  elif [ "$RUNNING" -ge "$MAX" ]; then state=slot
  elif [ "$(ahead 1)" != 0 ]; then state=line
  elif [ "${LIGHT_YIELD:-}" = 1 ] && brake; then
    state=$BUSY; braked=1
    # long enough: one job may run alone. Looked at again, because the brake took a few seconds.
    if [ $((before + SECONDS)) -ge "$YWAIT" ]; then running; [ "$RUNNING" = 0 ] && state=alone; fi
  fi
  if [ -z "$state" ] || [ "$state" = alone ]; then   # it would start: is that still so for the battery as it is now?
    was=$WHY; battery now; if holds "$WEIGHT"; then state=battery; else WHY=$was; fi
  fi
  if [ -z "$state" ] || [ "$state" = alone ]; then
    if [ "$(ahead 1)" = 0 ]; then
      i=1; while [ "$i" -le "$MAX" ]; do take "$DIR/$NAME.$i" && break 2; i=$((i + 1)); done
    fi
    state=slot   # someone was faster
  fi
  case "$state" in
    slot) if [ "$RUNNING" -ge "$MAX" ]; then note="all $MAX places are taken"; else note="another job was quicker; it looks again in a moment"; fi ;;
    line) note="it is not first in line; the jobs above it go first" ;;
    battery) note="$WHY" ;;
    cpu)  note="the CPU is busy ($WHY) and this bridge gives way; after $YWAIT s in line it runs anyway, if no other job of its lane does" ;;
    *)    note="$WHY, and another job of its lane runs; it starts when that job ends or memory is free again" ;;
  esac
  [ "$note" = "$NOTE" ] || { NOTE="$note"; ticket; }
  # say what it waits for: at once, when the reason changes, and every REPORT seconds
  if [ "$state" != "$said" ] || [ "$SECONDS" -ge "$next" ]; then
    still=""; [ "$said" = "$state" ] && still="still waiting after ${SECONDS}s. "
    case "$state" in
      slot) n=$(ahead 999); line=""; [ "$n" = 0 ] || line="$n before me in line. "
            if [ -n "$still" ]; then echo "light.sh: $still${line}Held by:" >&2
            else echo "light.sh: $RUNNING $KIND jobs already running; waiting for a slot ($DIR). ${line}Held by:" >&2; fi
            holders ;;
      line) echo "light.sh: ${still}waiting in line: $(ahead 999) $KIND jobs came first" >&2 ;;
      battery) echo "light.sh: $still$WHY. It goes on by itself; nothing to do." >&2 ;;
      cpu)  echo "light.sh: ${still}the machine is busy ($WHY) and this bridge gives way; waiting for CPU. Busiest now:" >&2; busiest ;;
      memory) echo "light.sh: ${still}the machine is short of memory ($WHY); a big job waits for memory" >&2 ;;
    esac
    said=$state; next=$((SECONDS + REPORT)); [ "$state" = battery ] && next=$((SECONDS + REPORT * 15))   # half an hour
  fi
  if [ -n "$WAIT" ] && [ "$SECONDS" -ge "$WAIT" ]; then
    case "$state" in cpu|memory) echo "light.sh: still busy after ${SECONDS}s ($WHY); not run: $*" >&2 ;;
      battery) echo "light.sh: still waiting for the charger after ${SECONDS}s; not run: $*" >&2 ;;
      *) echo "light.sh: no slot after ${SECONDS}s; not run: $*" >&2 ;; esac
    leave; exit 75
  fi
  sleep "$POLL"
done
SLOT="$DIR/$NAME.$i"
rm -f "$TICKET"; trap - TERM INT HUP
( umask 077; record running "$SLOT" ); export ROUNDHOUSE_JOB_ID="$RID"
if [ "$state" = alone ]; then echo "light.sh: still short of $BUSY after $((before + SECONDS))s ($WHY), but no other $KIND job runs; going on alone" >&2
elif [ "$braked" = 1 ]; then echo "light.sh: the machine is free again after ${SECONDS}s; going on" >&2; fi
[ -n "$said" ] && echo "light.sh: got ${SLOT##*/} after ${SECONDS}s" >&2

export LIGHT_HELD="$SLOT"
[ "${TO:-0}" -gt 0 ] 2>/dev/null || TO=0
[ "${SILENT:-0}" -gt 0 ] 2>/dev/null || SILENT=0
[ "$TO$SILENT" = 00 ] && exec nice -n "$NICE" "$@"
# With a limit: perl keeps this pid (the slot's) and runs the command in its own process group, killed whole at
# the limit (as tools/git-limit.sh gl_run); a TERM, INT or HUP to perl is passed on to that group. With LIGHT_SILENT_SECS
# the output passes through perl, which notes its time in <slot>/out; a second of silence counts only while the Mac is awake.
exec nice -n "$NICE" perl -e '
  use strict; use IO::Handle; use POSIX ":sys_wait_h";
  my ($to, $silent, $slot) = splice @ARGV, 0, 3; my @pipes;
  if ($silent) { for (1, 2) { pipe(my $r, my $w) or die "light.sh: pipe: $!\n"; push @pipes, [$r, $w] } }
  my $pid = fork(); defined $pid or die "light.sh: fork: $!\n";
  if (!$pid) {
    setpgrp(0, 0);
    if ($silent) { open(STDOUT, ">&", $pipes[0][1]); open(STDERR, ">&", $pipes[1][1]) }
    exec @ARGV or exit 127;
  }
  my $stop = sub { kill "TERM", -$pid; sleep 1; kill "KILL", -$pid; waitpid($pid, 0); exit $_[0] };
  my $ended = sub { exit($? & 127 ? 128 + ($? & 127) : $? >> 8) };
  $SIG{ALRM} = sub { print STDERR "light.sh: killed after ${to}s\n"; $stop->(124) };
  $SIG{TERM} = sub { $stop->(143) }; $SIG{INT} = sub { $stop->(130) }; $SIG{HUP} = sub { $stop->(129) };
  $SIG{PIPE} = sub { $stop->(141) };
  alarm $to if $to;
  if (!$silent) { waitpid($pid, 0); alarm 0; $ended->() }
  $SIG{CHLD} = sub { };
  my $note = sub { open(my $f, ">", "$slot/out") };
  my %to = (fileno($pipes[0][0]) => [$pipes[0][0], \*STDOUT], fileno($pipes[1][0]) => [$pipes[1][0], \*STDERR]);
  close $_->[1] for @pipes; $note->();
  my ($quiet, $last, $noted, $over, $status) = (0, time, time, 0, 0);
  while (1) {
    if (!$over && waitpid($pid, WNOHANG) == $pid) { $status = $?; $over = time; alarm 0 }
    my $bits = ""; vec($bits, $_, 1) = 1 for keys %to;
    my $n = select(my $ready = $bits, undef, undef, $over ? 0.1 : 0.5);
    for my $fd ($n > 0 ? grep { vec($ready, $_, 1) } keys %to : ()) {
      my $got = sysread($to{$fd}[0], my $buf, 65536);
      if (!$got) { delete $to{$fd} if defined $got; next }
      my $at = 0; while ($at < $got) { my $w = syswrite($to{$fd}[1], $buf, $got - $at, $at); if (defined $w) { $at += $w } elsif (!$!{EINTR}) { last } }
      $quiet = 0; if (time != $noted) { $noted = time; $note->() }
    }
    # over: pass on what is still there, but do not stay for a child it left behind that prints on and on
    if ($over) { if ($n == 0 || !%to || time - $over > 2) { $? = $status; $ended->() } next }
    my $t = time; my $d = $t - $last; $last = $t; $quiet += $d > 2 ? 2 : $d if $d > 0;
    if ($quiet >= $silent) { alarm 0; print STDERR "light.sh: ended after ${silent}s without output\n"; $stop->(124) }
  }' "$TO" "$SILENT" "$SLOT" "$@"
