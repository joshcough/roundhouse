#!/bin/bash
# tools/sim-silent.sh — no iOS simulator makes sound on this Mac (to-do #845). One file, no dependencies beyond Xcode's
# command line tools; other repos copy it as it is.
#   sim-silent.sh run -- <command...>   run the command (a test run that boots or uses simulators) with a watch beside
#                                       it: every SIM_SILENT_EVERY seconds (default 2) each booted simulator is set to
#                                       volume 0. Exit: the command's own status; 70 when a simulator could not be
#                                       silenced (it is shut down at once) or its volume came back during the run.
#                                       The command's own `xcrun simctl boot` (and `bootstatus -b`) returns only once
#                                       that simulator is at volume 0, and its `simctl launch` and `openurl` wait for
#                                       the 0 too (see gate below). Simulators it creates or boots get the lock below.
#   sim-silent.sh boot <udid> [<simctl boot options>]
#                                       boot this simulator, set volume 0 and return when it took; nothing else may
#                                       launch in it before that. Exit 1 (and shut down) when it did not.
#   sim-silent.sh now [<udid>...]       set volume 0 on these booted simulators (default: every booted one) and check
#                                       it took. Exit 1 when one is not silent: that simulator is shut down, so nothing
#                                       can play through it. Run this right after a boot, before anything launches.
#   sim-silent.sh delete <udid>...      delete these simulators and their disk space: shut down, take the lock below off,
#                                       `simctl delete`, then look that neither the simulator's folder nor a Deleting-
#                                       folder of it is left. Exit 1 and a loud line when one is. Only full udids are
#                                       taken (never "all", "unavailable" or a name). Inside `run` the command's own
#                                       `xcrun simctl delete <udid>` does the same.
#   sim-silent.sh check [<udid>...]     read only: print each booted simulator's volume; exit 1 unless all are 0.
# Why the volume, measured on Xcode 27.2 / iOS 27.2 with a tool that rendered digital silence inside a simulator while
# the host's CoreAudio clients were listed:
#   - a simulator's processes open the Mac's default output device themselves. Its saved output device
#     (<device data>/var/run/com.apple.coresimulator.audio.plist) cannot point at nothing: a device id the Mac does not
#     have falls back to the default device at boot, and the Mac has no silent device to name.
#   - the simulator's own volume can be set. SpringBoard publishes it as the state of the Darwin notification
#     com.apple.springboard.volumestate (0-100); the simulator's bridge copies that state to sim_volume in
#     <device data>/var/run/simulatoraudio/audiosettings.plist, which the simulated audio stack reads
#     (AVAudioSession.outputVolume then reads 0.0, for every process in the simulator: engines, players, speech, web
#     views). Audio still runs, so tests behave the same; it only has no level.
#   - the volume is back at its default (60) on every boot and the settings file is rewritten then, so it is set per
#     boot, never once per device. That is why `run` keeps a watch and `now` comes after the boot, and why the watch
#     forgets a simulator that was shut down (to-do #2846): its next boot starts at 60 again, which is no come-back.
#   - a settings file that cannot be rewritten holds (measured 2026-12-25, a freshly erased simulator): with sim_volume 0
#     in a read-only file in a read-only folder before the boot, SpringBoard still published 60 (9 s after bootstatus had
#     returned), the file stayed 0 and a process inside read outputVolume 0.0 from its first moment on. So `boot`, and
#     `simctl create` and `simctl boot` inside `run`, lock the file first: the simulator is silent before its boot
#     begins, on every later boot too, whoever boots it. `simctl erase` takes the lock away; the next boot sets it again.
#     `now <udid>` locks it too, once it is at 0: a boot's 60 can still come after bootstatus and after our first 0.
#     To hear a simulator again: chmod -R u+w <device data>/var/run/simulatoraudio.
#   - a bare `simctl delete` cannot empty that read-only folder: it says it worked, the simulator is off the list, and
#     its data stays for good in a Deleting-<random uuid> folder in the user's temporary folder (49 of them held 116 GB
#     after one day, to-do #3116). `delete` makes the folder writable first, when the simulator is down and plays nothing.
#   - the file outlives a shutdown: until it is rewritten, a 0 in it is the last boot's, not this one's. A file that is
#     not locked and is older than the boot therefore counts as no volume yet.
# Nothing here plays a sound or touches the Mac's own volume or output device.
#   SIM_SILENT_EVERY    seconds between the watch's passes (default 2)
#   SIM_SILENT_WAIT     seconds `now` waits for a simulator's settings to show volume 0 (default 20), counted from when
#                       the simulator can take the post (below)
#   SIM_SILENT_READY    seconds `now` first waits for a booting simulator to take the post at all (default 120): a
#                       freshly created device's first boot on a busy Mac can still be bringing up its launchd jobs
#                       and audio bridge after `simctl bootstatus -b` returns, so a 0 posted then is lost or the
#                       settings file is not there yet, and 20 s was not always enough (2026-12-16: a fresh tools/test.sh
#                       simulator was refused at volume 60). Nothing is installed or launched while it waits.
#   SIM_SILENT_BOOT     seconds after a simulator has finished booting (`simctl bootstatus`) and been silent in which a
#                       returning volume is still its boot (default 30). While its boot is still going, a returning
#                       volume is always its boot: SpringBoard publishes its default 60 late in a boot, and on a busy Mac
#                       that came more than 30 s after the watch first silenced a simulator another run had just booted
#                       (to-do #1744: a Roundhouse UI test booted an iPhone while another app's run's watch was up; nothing
#                       was launched on it yet, but the run failed as "came back"). A boot that has not finished within
#                       SIM_SILENT_READY seconds of the watch first seeing the simulator counts as finished then.
#   SIM_SILENT_GONE     seconds `delete` waits for the folders to be gone (default 60)
#   SIM_SILENT_TEMP     where simctl puts what it is deleting (default: the user's temporary folder, whatever TMPDIR says)
#   SIM_SILENT_DEVICES  the simulators' folder (default ~/Library/Developer/CoreSimulator/Devices)
# Inside `run` the command sees SIM_SILENT=1.
set -u
EVERY="${SIM_SILENT_EVERY:-2}"
WAIT="${SIM_SILENT_WAIT:-20}"
READY="${SIM_SILENT_READY:-120}"
BOOT="${SIM_SILENT_BOOT:-30}"
GONE="${SIM_SILENT_GONE:-60}"
TEMP="${SIM_SILENT_TEMP:-$(getconf DARWIN_USER_TEMP_DIR 2>/dev/null || echo "${TMPDIR:-/tmp}")}"; TEMP="${TEMP%/}"
DEVICES="${SIM_SILENT_DEVICES:-$HOME/Library/Developer/CoreSimulator/Devices}"
NOTE=com.apple.springboard.volumestate
say() { echo "sim-silent: $*" >&2; }

# The booted simulators; 1 when simctl gives no answer (that is not "none is booted").
booted() {
  local out
  out="$(xcrun simctl list devices booted 2>/dev/null)" || return 1
  echo "$out" | grep -F '(Booted)' | grep -oE '[0-9A-Fa-f]{8}(-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}' || true
}
# Which boot of the simulator this is: the boot time CoreSimulator writes for every boot; empty when it is not there.
boot_id() { grep -A1 -m1 SIMULATOR_BOOT_TIME "$DEVICES/$1/data/var/run/launchd_bootstrap.plist" 2>/dev/null | grep -oE '[0-9]{6,}' || true; }
# The volume the simulated audio stack reads; empty when the settings file is missing, has no volume yet, or is still the
# one of an earlier boot (a locked file holds for every boot).
volume() {
  local file="$DEVICES/$1/data/var/run/simulatoraudio/audiosettings.plist" id
  [ -f "$file" ] || return 0
  if [ -w "$file" ]; then
    id="$(boot_id "$1")"
    [ -n "$id" ] && [ "$(/usr/bin/stat -f %m "$file" 2>/dev/null || echo 0)" -lt "$id" ] && return 0
  fi
  /usr/bin/plutil -extract sim_volume raw -o - "$file" 2>/dev/null || true
}
# Volume 0 stored in the simulator's own data, read-only. Before its boot, or right after a 0 that took (the file is
# replaced in one step, so a process never finds it missing). Never fails: without the lock the 0 is posted as before.
locked() { local d="$DEVICES/$1/data/var/run/simulatoraudio"; [ -f "$d/audiosettings.plist" ] && [ ! -w "$d/audiosettings.plist" ] && [ ! -w "$d" ] && [ "$(volume "$1")" = 0 ]; }
write_lock() {
  local d="$1" new="$1/.sim-silent.$$"
  mkdir -p "$d" && chmod u+w "$d" && cat > "$new" <<'PLIST' && chmod 444 "$new" && mv -f "$new" "$d/audiosettings.plist" && chmod 555 "$d"
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>sim_input_device_uid</key>
	<string>BuiltInMicrophoneDevice</string>
	<key>sim_output_device_uid</key>
	<string>BuiltInSpeakerDevice</string>
	<key>sim_ringer_state</key>
	<integer>1</integer>
	<key>sim_volume</key>
	<integer>0</integer>
</dict>
</plist>
PLIST
}
lock() {
  local i
  [ -d "$DEVICES/$1/data" ] || return 0
  locked "$1" && return 0
  # Again when the simulator's bridge wrote its own file in between.
  for i in 1 2 3; do
    write_lock "$DEVICES/$1/data/var/run/simulatoraudio" 2>/dev/null
    locked "$1" && { say "simulator $1: volume 0 locked in its own settings"; return 0; }
  done
  say "simulator $1: could not lock its volume; it is only set after each boot"
}
is_booted() { booted | grep -q "$1"; }
LAST_ERR=""
post_zero() {
  local out
  out="$(xcrun simctl spawn "$1" notifyutil -s "$NOTE" 0 2>&1)" || { LAST_ERR="set: $out"; return 1; }
  out="$(xcrun simctl spawn "$1" notifyutil -p "$NOTE" 2>&1)" || { LAST_ERR="post: $out"; return 1; }
  LAST_ERR=""
}
# Ready to take the post: notifyutil runs inside it and the audio bridge has written its settings file. Posts 0 while it
# waits (an early 0 that lands is fine). 1 when it is never ready within SIM_SILENT_READY seconds.
ready() {
  local u="$1" t=0
  while [ "$t" -lt "$READY" ]; do
    if post_zero "$u" && [ -n "$(volume "$u")" ]; then
      [ "$t" -gt 0 ] && say "simulator $u took the post after ${t}s"
      return 0
    fi
    sleep 2; t=$((t + 2))
  done
  return 1
}
# Set volume 0 and wait until the settings file shows it. 1 when it never does.
silence() {
  local u="$1" tries=$((WAIT * 2)) i=0
  ready "$u" || { say "simulator $u never took the post in ${READY}s${LAST_ERR:+ ($LAST_ERR)}"; return 1; }
  while [ "$i" -lt "$tries" ]; do
    # Post again every 2 s: early in a boot the bridge may not be listening yet, and SpringBoard may publish after us.
    if [ $((i % 4)) -eq 0 ]; then post_zero "$u" || true; fi
    sleep 0.5
    [ "$(volume "$u")" = 0 ] && return 0
    i=$((i + 1))
  done
  return 1
}
# Could not be silenced: shut it down, so nothing can play through it.
refuse() {
  say "simulator $1 is NOT silent (volume '$(volume "$1")'${LAST_ERR:+; last post: $LAST_ERR}); shutting it down"
  xcrun simctl shutdown "$1" >/dev/null 2>&1 || true
}

cmd_now() {
  local list u bad=0 n=0
  if [ $# -gt 0 ]; then list="$*"; else list="$(booted)" || { say "simctl does not list the simulators"; return 1; }; fi
  for u in $list; do
    n=$((n + 1))
    if silence "$u"; then
      [ $# -gt 0 ] && lock "$u"   # one that was named is the caller's own; the others are only set to 0
      say "simulator $u is silent (volume 0)"
    else refuse "$u"; bad=1; fi
  done
  [ "$n" -gt 0 ] || say "no booted simulator"
  return "$bad"
}

cmd_boot() {
  [ $# -gt 0 ] || { echo "usage: sim-silent.sh boot <udid> [<simctl boot options>]" >&2; exit 2; }
  is_booted "$1" || lock "$1"
  xcrun simctl boot "$@" || is_booted "$1" || { say "simulator $1 did not boot"; return 1; }
  cmd_now "$1"
}

cmd_check() {
  local list u v bad=0
  if [ $# -gt 0 ]; then list="$*"; else list="$(booted)" || { say "simctl does not list the simulators"; return 1; }; fi
  for u in $list; do
    v="$(volume "$u")"
    echo "$u volume ${v:-unknown}"
    [ "$v" = 0 ] || bad=1
  done
  return "$bad"
}

is_udid() { [[ "$1" =~ ^[0-9A-Fa-f]{8}(-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}$ ]]; }
# What is left on disk of simulator $1: its folder, or the Deleting- folder its data was moved to. That one has a random
# name, so it is known by the data folder's own number $2, which a move keeps.
left_of() {
  local d
  [ ! -e "$DEVICES/$1" ] || echo "$DEVICES/$1"
  [ -n "$2" ] || return 0
  for d in "$TEMP"/Deleting-*; do
    [ "$(/usr/bin/stat -f %i "$d/data" 2>/dev/null)" != "$2" ] || echo "$d"
  done
}
delete_one() {
  local u="$1" dir="$DEVICES/$1" node out rc=0 left end
  node="$(/usr/bin/stat -f %i "$dir/data" 2>/dev/null)"
  xcrun simctl shutdown "$u" >/dev/null 2>&1 || true
  # The lock comes off only a simulator that is surely down: a booted one could play.
  out="$(booted)" || { say "simulator $u: NOT deleted, simctl does not list the simulators"; return 1; }
  case "$out" in *"$u"*) say "simulator $u: NOT deleted, it does not shut down"; return 1 ;; esac
  if [ -d "$dir/data/var/run/simulatoraudio" ] && [ ! -L "$dir/data/var/run/simulatoraudio" ]; then
    chmod -R u+w "$dir/data/var/run/simulatoraudio" || true
  fi
  out="$(SIM_SILENT_DELETING=1 xcrun simctl delete "$u" 2>&1)" || rc=$?
  end=$(($(date +%s) + GONE))
  while left="$(left_of "$u" "$node")"; [ "$rc" -eq 0 ] && [ -n "$left" ] && [ "$(date +%s)" -lt "$end" ]; do sleep 1; done
  [ ! -d "$dir/data" ] || lock "$u"   # still there: silent again on its next boot
  if [ "$rc" -ne 0 ] || [ -n "$left" ]; then
    say "simulator $u is NOT GONE${out:+ ($out)}"
    [ -z "$left" ] || echo "$left" | while IFS= read -r d; do say "  STILL ON DISK: $d"; done
    return 1
  fi
  say "simulator $u is deleted, nothing of it is left on disk"
}
cmd_delete() {
  local u bad=0
  [ $# -gt 0 ] || { echo "usage: sim-silent.sh delete <udid>..." >&2; exit 2; }
  for u in "$@"; do is_udid "$u" || { echo "sim-silent.sh delete: '$u' is not a simulator's udid; nothing was deleted" >&2; exit 2; }; done
  # In capitals, as simctl lists them: a booted simulator must be seen as one.
  for u in "$@"; do delete_one "$(printf '%s' "$u" | tr a-f A-F)" || bad=1; done
  return "$bad"
}

# Forget what the watch knew of a simulator's earlier boot. up/<udid> is named by the watch's count of its boots, so an
# old boot's waiter that returns late says nothing about the new boot.
forget() { rm -f "$1/found/$2" "$1/seen/$2" "$1/boot/$2"; echo x >> "$1/nth/$2"; }
up_file() { echo "$1/up/$2.$(cat "$1/nth/$2" 2>/dev/null | wc -l | tr -d ' ')"; }
# When a simulator's boot counts as finished, for the watch: the time `simctl bootstatus` returned for it (up_file,
# written by a waiter started the first time the watch sees it), or SIM_SILENT_READY seconds after that first sighting
# (found/<udid>) when it has not returned by then. Empty while the boot is still going.
boot_done_at() {
  local dir="$1" u="$2" found up
  up="$(up_file "$dir" "$u")"
  if [ -s "$up" ]; then cat "$up"; return; fi
  found="$(cat "$dir/found/$u" 2>/dev/null)" || return 0
  [ -n "$found" ] && [ $(($(date +%s) - found)) -ge "$READY" ] && echo $((found + READY))
  return 0
}
# The watch: one pass over the booted simulators. $1 = the folder with its notes (found/<udid> holds the time the watch
# first saw this boot of it, boot/<udid> which boot that is, up/<udid>.<n> when the boot finished, seen/<udid> when it was
# first silent, nth/<udid> a line per earlier boot; silenced, passes, failed, back, waiters).
# A simulator that is no longer booted, or has another boot time than before, is forgotten: its next boot starts anew.
# A volume that returns while a simulator is still booting, or in the first SIM_SILENT_BOOT seconds after it has both
# finished booting and been silent, is its boot (SpringBoard publishes its volume late in the boot, perhaps after our
# first 0) and is only set to 0 again; later it counts as "came back" and fails the run.
watch_pass() {
  local dir="$1" u v now first fin list id up
  list="$(booted)" || return 0   # no answer: this pass checked nothing, and nobody was shut down
  for u in $(ls "$dir/found"); do
    case "$list" in *"$u"*) ;; *) forget "$dir" "$u" ;; esac
  done
  for u in $list; do
    v="$(volume "$u")"   # before the boot time: a boot that lands in between is then seen as one
    id="$(boot_id "$u")"
    if [ -e "$dir/found/$u" ] && [ -n "$id" ] && [ "$id" != "$(cat "$dir/boot/$u" 2>/dev/null)" ]; then
      # No boot time noted yet (its file came late): the same boot, now with a name.
      if [ -s "$dir/boot/$u" ]; then forget "$dir" "$u"; else echo "$id" > "$dir/boot/$u"; fi
    fi
    if [ ! -e "$dir/found/$u" ]; then
      date +%s > "$dir/found/$u"; echo "$id" | grep . > "$dir/boot/$u"
      if [ -e "$dir/nth/$u" ]; then
        if [ "$v" = 0 ]; then say "simulator $u was booted again, and is at volume 0"
        else say "simulator $u was booted again: a new boot starts at volume 60; setting 0"; fi
      fi
      up="$(up_file "$dir" "$u")"
      # bootstatus (no -b) waits for a booting simulator to finish and returns at once for a booted one. No output:
      # the run's folder may be gone by the time it returns.
      ( xcrun simctl bootstatus "$u" >/dev/null 2>&1 & echo "$!" >> "$dir/waiters"; wait "$!"; date +%s > "$up" ) >/dev/null 2>&1 &
    fi
    if [ "$v" != 0 ]; then
      fin="$(boot_done_at "$dir" "$u")"
      if [ -e "$dir/seen/$u" ] && [ -n "$fin" ]; then
        now="$(date +%s)"; first="$(cat "$dir/seen/$u")"
        [ "$fin" -gt "$first" ] && first="$fin"
        if [ $((now - first)) -gt "$BOOT" ]; then echo "$u $v" >> "$dir/back"; say "simulator $u: volume came back ($v); setting 0 again"; fi
      elif [ -e "$dir/seen/$u" ]; then
        say "simulator $u is still booting: its boot set volume $v; setting 0 again"
      fi
      if ! silence "$u"; then echo "$u" >> "$dir/failed"; refuse "$u"; continue; fi
    fi
    [ -e "$dir/seen/$u" ] || { date +%s > "$dir/seen/$u"; echo "$u" >> "$dir/silenced"; }
  done
  echo x >> "$dir/passes"
}

# The `xcrun` the command of a run finds first on its PATH: a boot returns only when the simulator is at volume 0, and a
# launch waits for that, so nothing starts in a simulator before the first 0 of its boot, however long the watch's next
# pass is away. Everything else goes straight to the real xcrun. (xcodebuild does not go through it: boot the simulator
# first, as the test runners do.)
gate() {
  local real="$1" u="" a rc how=""; shift
  if [ "${1:-}" = simctl ]; then
    case "${2:-}" in
      create) how=create ;;
      boot) how=after ;;
      bootstatus) case " $* " in *" -b "*) how=after ;; esac ;;
      launch|openurl) how=before ;;
      delete) # full udids only; "all", "unavailable" and names stay simctl's own business
        [ $# -lt 3 ] || [ -n "${SIM_SILENT_DELETING:-}" ] || how=delete
        for a in "${@:3}"; do is_udid "$a" || how=""; done ;;
    esac
  fi
  [ -n "$how" ] || exec "$real" "$@"
  if [ "$how" = delete ]; then cmd_delete "${@:3}"; return; fi
  if [ "$how" = create ]; then
    a="$("$real" "$@")"; rc=$?
    [ -z "$a" ] || echo "$a"
    [ "$rc" -ne 0 ] || lock "$a"
    return "$rc"
  fi
  for a in "${@:3}"; do case "$a" in -*) ;; *) u="$a"; break ;; esac; done
  if is_udid "$u"; then set -- "$u" "$@"; else set -- "" "$@"; fi
  u="$1"; shift   # empty for a name or "booted": every booted simulator is checked then
  if [ "$how" = before ]; then
    [ -z "$u" ] || is_booted "$u" || exec "$real" "$@"   # not booted: simctl says so itself
    if [ -z "$u" ] || [ "$(volume "$u")" != 0 ]; then cmd_now ${u:+"$u"} || { say "not launched: a simulator is not silent"; return 70; }; fi
    exec "$real" "$@"
  fi
  [ -z "$u" ] || is_booted "$u" || lock "$u"
  rc=0; "$real" "$@" || rc=$?
  [ "$rc" -ne 0 ] && [ -n "$u" ] && ! is_booted "$u" && return "$rc"   # it did not boot: nothing to silence
  cmd_now ${u:+"$u"} || return 70
  return "$rc"
}

cmd_run() {
  [ "${1:-}" = "--" ] && shift
  [ $# -gt 0 ] || { echo "usage: sim-silent.sh run -- <command...>" >&2; exit 2; }
  local dir; dir="$(mktemp -d "${TMPDIR:-/tmp}/sim-silent.XXXXXX")"
  mkdir "$dir/seen" "$dir/found" "$dir/up" "$dir/boot" "$dir/nth" "$dir/bin"; : > "$dir/silenced"; : > "$dir/passes"; : > "$dir/failed"; : > "$dir/back"; : > "$dir/waiters"
  ( nap=""; trap '[ -n "$nap" ] && kill "$nap" 2>/dev/null; exit 0' TERM INT
    while :; do watch_pass "$dir"; sleep "$EVERY" >/dev/null 2>&1 & nap=$!; wait "$nap"; done ) &
  local watch=$!
  local self; self="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
  printf '#!/bin/bash\nexec /bin/bash %q gate %q "$@"\n' "$self" "$(command -v xcrun)" > "$dir/bin/xcrun"; chmod +x "$dir/bin/xcrun"
  SIM_SILENT=1 PATH="$dir/bin:$PATH" "$@" &
  local child=$!
  trap 'kill -TERM "$child" 2>/dev/null' INT TERM HUP
  local rc=0; wait "$child" || rc=$?
  # A signal ends `wait` early with the command still going: wait for it for real.
  while kill -0 "$child" 2>/dev/null; do wait "$child" || rc=$?; done
  trap - INT TERM HUP
  kill -TERM "$watch" 2>/dev/null; wait "$watch" 2>/dev/null
  watch_pass "$dir"   # the last word: what is still booted is silent now
  local passes seen failed back
  passes="$(wc -l < "$dir/passes" | tr -d ' ')"; seen="$(sort -u "$dir/silenced" | wc -l | tr -d ' ')"
  failed="$(sort -u "$dir/failed" | wc -l | tr -d ' ')"; back="$(wc -l < "$dir/back" | tr -d ' ')"
  local w; for w in $(cat "$dir/waiters"); do kill "$w" 2>/dev/null; done   # bootstatus waiters still going
  rm -rf "$dir"
  if [ "$failed" -gt 0 ] || [ "$back" -gt 0 ]; then
    say "NOT SILENT: $failed simulator(s) could not be set to volume 0 (shut down), volume came back $back time(s); $passes checks"
    exit 70
  fi
  say "silent: $seen simulator(s) at volume 0 in every one of $passes checks"
  exit "$rc"
}

case "${1:-}" in
  run) shift; cmd_run "$@" ;;
  now) shift; cmd_now "$@" ;;
  check) shift; cmd_check "$@" ;;
  boot) shift; cmd_boot "$@" ;;
  delete) shift; cmd_delete "$@" ;;
  gate) shift; gate "$@" ;;   # only from the xcrun that `run` writes
  *) echo "usage: sim-silent.sh run -- <command...> | boot <udid> | now [<udid>...] | delete <udid>... | check [<udid>...]" >&2; exit 2 ;;
esac
