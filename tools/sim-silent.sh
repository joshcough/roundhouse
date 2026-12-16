#!/bin/bash
# tools/sim-silent.sh — no iOS simulator makes sound on this Mac (to-do #845). One file, no dependencies beyond Xcode's
# command line tools; other repos copy it as it is.
#   sim-silent.sh run -- <command...>   run the command (a test run that boots or uses simulators) with a watch beside
#                                       it: every SIM_SILENT_EVERY seconds (default 2) each booted simulator is set to
#                                       volume 0. Exit: the command's own status; 70 when a simulator could not be
#                                       silenced (it is shut down at once) or its volume came back during the run.
#   sim-silent.sh now [<udid>...]       set volume 0 on these booted simulators (default: every booted one) and check
#                                       it took. Exit 1 when one is not silent: that simulator is shut down, so nothing
#                                       can play through it. Run this right after a boot, before anything launches.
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
#     boot, never once per device. That is why `run` keeps a watch and `now` comes after the boot.
# Nothing here plays a sound or touches the Mac's own volume or output device.
#   SIM_SILENT_EVERY    seconds between the watch's passes (default 2)
#   SIM_SILENT_WAIT     seconds `now` waits for a simulator's settings to show volume 0 (default 20), counted from when
#                       the simulator can take the post (below)
#   SIM_SILENT_READY    seconds `now` first waits for a booting simulator to take the post at all (default 120): a
#                       freshly created device's first boot on a busy Mac can still be bringing up its launchd jobs
#                       and audio bridge after `simctl bootstatus -b` returns, so a 0 posted then is lost or the
#                       settings file is not there yet, and 20 s was not always enough (2026-12-16: a fresh tools/test.sh
#                       simulator was refused at volume 60). Nothing is installed or launched while it waits.
#   SIM_SILENT_BOOT     seconds after a simulator is first silent in which a returning volume is its boot (default 30)
#   SIM_SILENT_DEVICES  the simulators' folder (default ~/Library/Developer/CoreSimulator/Devices)
# Inside `run` the command sees SIM_SILENT=1.
set -u
EVERY="${SIM_SILENT_EVERY:-2}"
WAIT="${SIM_SILENT_WAIT:-20}"
READY="${SIM_SILENT_READY:-120}"
BOOT="${SIM_SILENT_BOOT:-30}"
DEVICES="${SIM_SILENT_DEVICES:-$HOME/Library/Developer/CoreSimulator/Devices}"
NOTE=com.apple.springboard.volumestate
say() { echo "sim-silent: $*" >&2; }

booted() { xcrun simctl list devices booted 2>/dev/null | grep -F '(Booted)' | grep -oE '[0-9A-Fa-f]{8}(-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}' || true; }
# The volume the simulated audio stack reads; empty when the settings file is missing or has no volume yet.
volume() { /usr/bin/plutil -extract sim_volume raw -o - "$DEVICES/$1/data/var/run/simulatoraudio/audiosettings.plist" 2>/dev/null || true; }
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
    if post_zero "$u" && [ -f "$DEVICES/$u/data/var/run/simulatoraudio/audiosettings.plist" ]; then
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
  if [ $# -gt 0 ]; then list="$*"; else list="$(booted)"; fi
  for u in $list; do
    n=$((n + 1))
    if silence "$u"; then say "simulator $u is silent (volume 0)"; else refuse "$u"; bad=1; fi
  done
  [ "$n" -gt 0 ] || say "no booted simulator"
  return "$bad"
}

cmd_check() {
  local list u v bad=0
  if [ $# -gt 0 ]; then list="$*"; else list="$(booted)"; fi
  for u in $list; do
    v="$(volume "$u")"
    echo "$u volume ${v:-unknown}"
    [ "$v" = 0 ] || bad=1
  done
  return "$bad"
}

# The watch: one pass over the booted simulators. $1 = the folder with its notes (seen/<udid> holds the time it was
# first silent; passes, failed, back). A volume that returns in a simulator's first SIM_SILENT_BOOT seconds is its boot
# (SpringBoard publishes its volume once it is up, perhaps after our first 0) and is only set to 0 again; later it
# counts as "came back" and fails the run.
watch_pass() {
  local dir="$1" u v now first
  for u in $(booted); do
    v="$(volume "$u")"
    if [ "$v" != 0 ]; then
      if [ -e "$dir/seen/$u" ]; then
        now="$(date +%s)"; first="$(cat "$dir/seen/$u")"
        if [ $((now - first)) -gt "$BOOT" ]; then echo "$u $v" >> "$dir/back"; say "simulator $u: volume came back ($v); setting 0 again"; fi
      fi
      if ! silence "$u"; then echo "$u" >> "$dir/failed"; refuse "$u"; continue; fi
    fi
    [ -e "$dir/seen/$u" ] || date +%s > "$dir/seen/$u"
  done
  echo x >> "$dir/passes"
}

cmd_run() {
  [ "${1:-}" = "--" ] && shift
  [ $# -gt 0 ] || { echo "usage: sim-silent.sh run -- <command...>" >&2; exit 2; }
  local dir; dir="$(mktemp -d "${TMPDIR:-/tmp}/sim-silent.XXXXXX")"
  mkdir "$dir/seen"; : > "$dir/passes"; : > "$dir/failed"; : > "$dir/back"
  ( trap 'exit 0' TERM INT; while :; do watch_pass "$dir"; sleep "$EVERY"; done ) &
  local watch=$!
  SIM_SILENT=1 "$@" &
  local child=$!
  trap 'kill -TERM "$child" 2>/dev/null' INT TERM HUP
  local rc=0; wait "$child" || rc=$?
  # A signal ends `wait` early with the command still going: wait for it for real.
  while kill -0 "$child" 2>/dev/null; do wait "$child" || rc=$?; done
  trap - INT TERM HUP
  kill -TERM "$watch" 2>/dev/null; wait "$watch" 2>/dev/null
  watch_pass "$dir"   # the last word: what is still booted is silent now
  local passes seen failed back
  passes="$(wc -l < "$dir/passes" | tr -d ' ')"; seen="$(ls "$dir/seen" | wc -l | tr -d ' ')"
  failed="$(sort -u "$dir/failed" | wc -l | tr -d ' ')"; back="$(wc -l < "$dir/back" | tr -d ' ')"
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
  *) echo "usage: sim-silent.sh run -- <command...> | now [<udid>...] | check [<udid>...]" >&2; exit 2 ;;
esac
