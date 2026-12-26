#!/bin/bash
# tools/sim-silent.sh — no iOS simulator makes sound on this Mac (to-do #845). One file, no dependencies beyond Xcode's
# command line tools; other repos copy it as it is.
#   sim-silent.sh run -- <command...>   run the command (a test run that boots or uses simulators) with a watch beside
#                                       it: every SIM_SILENT_EVERY seconds (default 2) each of ITS simulators is set to
#                                       volume 0. Exit: the command's own status; 70 when one of them could not be
#                                       silenced (it is shut down at once), its volume came back during the run, or the
#                                       watch did not live to the end. Its simulators: every udid in the command's words
#                                       or in $SIM, and every one the command creates, boots or launches in through
#                                       `xcrun simctl`. All others: see "Whose simulator" below.
#                                       The command's own `xcrun simctl boot` (and `bootstatus -b`) returns only once
#                                       that simulator is at volume 0, and its `simctl launch` and `openurl` wait for
#                                       the 0 too (see gate below). Simulators it creates or boots get the lock below.
#   sim-silent.sh boot <udid> [<simctl boot options>]
#                                       lock volume 0 in its data, boot it, and return when it is at volume 0; nothing
#                                       else may launch in it before that. Exit 1 (and shut down) when it is not. Boot
#                                       with this, not with a bare `simctl boot`: a fresh device then never has its 60.
#   sim-silent.sh now [<udid>...]       set volume 0 on these booted simulators (default: every booted one, by the rule
#                                       under "Whose simulator" below) and check it took. Exit 1 when one is not silent: that simulator is shut down, so nothing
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
# Whose simulator (to-do #3278: a run once shut down another run's simulator, still booting, in the middle of its test):
#   - `run`, `boot` and `now <udid>` put a claim on their simulators: a file <udid>.<pid> in SIM_SILENT_WATCHES. It counts
#     while that process lives and keeps touching it, so the claim of one that died or hangs counts for nothing.
#   - one's own simulator is kept at volume 0, and shut down when it does not get there.
#   - one that somebody else's live claim is on is left alone: its own watch does the same for it.
#   - one that nobody watches: every watch, and `now` without a udid, posts the 0 to it, and shuts it down when it is still
#     not silent SIM_SILENT_GRACE seconds after its boot (shared_rule; the same rule for everyone).
# Nothing here plays a sound or touches the Mac's own volume or output device.
#   SIM_SILENT_EVERY    seconds between the watch's passes (default 2)
#   SIM_SILENT_WAIT     seconds the 0 is posted again and again (every 2 s) until the settings show it (default 60),
#                       counted from when the simulator takes the post (below). At most 20 for one that was silent and
#                       whose boot is over: something may be playing in it.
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
#   SIM_SILENT_GRACE    how old the boot of a simulator that nobody watches must be before it is shut down for not being
#                       silent (default 180)
#   SIM_SILENT_CALL     seconds one simctl call may take (default 30); it is ended then and tried again
#   SIM_SILENT_WATCHES  the folder with the claims (default: sim-silent-watches in the user's temporary folder)
#   SIM_SILENT_GONE     seconds `delete` waits for the folders to be gone (default 60)
#   SIM_SILENT_TEMP     where simctl puts what it is deleting (default: the user's temporary folder, whatever TMPDIR says)
#   SIM_SILENT_DEVICES  the simulators' folder (default ~/Library/Developer/CoreSimulator/Devices)
# Inside `run` the command sees SIM_SILENT=1, and SIM_SILENT_OWN: the folder with a file per simulator of this run.
set -u
EVERY="${SIM_SILENT_EVERY:-2}"
WAIT="${SIM_SILENT_WAIT:-60}"
READY="${SIM_SILENT_READY:-120}"
BOOT="${SIM_SILENT_BOOT:-30}"
GONE="${SIM_SILENT_GONE:-60}"
GRACE="${SIM_SILENT_GRACE:-180}"
CALL="${SIM_SILENT_CALL:-30}"
TEMP="${SIM_SILENT_TEMP:-$(getconf DARWIN_USER_TEMP_DIR 2>/dev/null || echo "${TMPDIR:-/tmp}")}"; TEMP="${TEMP%/}"
WATCHES="${SIM_SILENT_WATCHES:-$TEMP/sim-silent-watches}"
DEVICES="${SIM_SILENT_DEVICES:-$HOME/Library/Developer/CoreSimulator/Devices}"
NOTE=com.apple.springboard.volumestate
say() { echo "sim-silent: $*" >&2; }
now_s() { date +%s; }
# simctl, ended after SIM_SILENT_CALL seconds: a simulator that hangs must not hang the watch.
sim() { /usr/bin/perl -e 'alarm shift; exec @ARGV or exit 127' "$CALL" xcrun simctl "$@"; }

# The booted simulators; 1 when simctl gives no answer (that is not "none is booted").
booted() {
  local out
  out="$(sim list devices booted 2>/dev/null)" || return 1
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
# Surely not running: simctl answers, and does not list it as booted or on its way up or down. Only then may the lock be
# written ahead of a boot: in a running simulator it would only look like a 0.
is_down() {
  local out
  out="$(sim list devices 2>/dev/null)" && [ -n "$out" ] || return 1
  case "$(echo "$out" | grep -iF "$1")" in *"(Booted)"*|*"(Booting)"*|*"(Shutting Down)"*) return 1 ;; esac
}
LAST_ERR=""
post_zero() {
  local out rc=0
  out="$(sim spawn "$1" notifyutil -s "$NOTE" 0 2>&1)" || { rc=$?; LAST_ERR="set: ${out:-simctl ended with $rc, 142 is no answer in ${CALL}s}"; return 1; }
  out="$(sim spawn "$1" notifyutil -p "$NOTE" 2>&1)" || { rc=$?; LAST_ERR="post: ${out:-simctl ended with $rc, 142 is no answer in ${CALL}s}"; return 1; }
  LAST_ERR=""
}
# Post 0 until the settings file shows it. A post early in a boot is lost (the audio bridge does not listen yet, or
# SpringBoard publishes its 60 after ours), so it is posted again every 2 s. $2 = a shorter limit than the two defaults.
# 0: silent. 1: the time is up, CAUSE says why. 2: it is not running any more, so there is nothing to silence.
CAUSE=""
silence() {
  local u="$1" ready="${2:-$READY}" wait="${2:-$WAIT}" start taken="" posts=0 i t
  CAUSE=""; start="$(now_s)"
  if locked "$u"; then post_zero "$u" || true; return 0; fi   # its audio read 0 from the first moment; the post is extra
  while :; do
    if post_zero "$u"; then
      posts=$((posts + 1))
      if [ -z "$taken" ] && [ -n "$(volume "$u")" ]; then
        taken="$(now_s)"; [ $((taken - start)) -lt 2 ] || say "simulator $u took the post after $((taken - start))s"
      fi
    elif is_down "$u"; then return 2; fi
    for i in 1 2 3 4; do sleep 0.5; [ "$(volume "$u")" != 0 ] || return 0; done
    t="$(now_s)"
    if [ -n "$taken" ]; then
      [ $((t - taken)) -lt "$wait" ] || { CAUSE="0 was posted $posts times in $((t - start))s and its sound service did not take it over"; return 1; }
    elif [ $((t - start)) -ge "$ready" ]; then
      CAUSE="it never took the post in ${ready}s${LAST_ERR:+ ($LAST_ERR)}"; return 1
    fi
  done
}
# Could not be silenced: shut it down, so nothing can play through it, and lock the 0 for its next boot.
refuse() {
  local i
  say "simulator $1 is NOT silent (volume '$(volume "$1")'): $CAUSE; shutting it down"
  for i in 1 2 3; do
    sim shutdown "$1" >/dev/null 2>&1 || true
    if is_down "$1"; then lock "$1" 2>/dev/null; return 0; fi
    sleep 1
  done
  say "simulator $1 does NOT shut down: it is still booted and not silent"
}

# Claims (see "Whose simulator" above). born: a process id may be used again, its start time then differs.
born() { TZ=UTC LC_ALL=C ps -o lstart= -p "$1" 2>/dev/null; }
upper() { printf '%s' "$1" | tr a-f A-F; }
claim() {   # $1 = simulator, $2 = the process that watches it. Also the touch that keeps a claim fresh.
  local f="$WATCHES/$1.$2"
  if [ -s "$f" ]; then touch "$f"; return; fi
  mkdir -p "$WATCHES" && born "$2" > "$WATCHES/.new.$1.$2" && mv -f "$WATCHES/.new.$1.$2" "$f"
}
unclaim() { rm -f "$WATCHES"/*."$1"; }   # every claim of process $1
watched_elsewhere() {   # $1 = simulator, $2 = the process that asks: does another live process watch it?
  local f pid
  for f in "$WATCHES/$1".*; do
    [ -e "$f" ] || continue
    pid="${f##*.}"; [ "$pid" != "$2" ] || continue
    if [ ! -s "$f" ] || [ "$(born "$pid")" != "$(cat "$f" 2>/dev/null)" ]; then rm -f "$f"; continue; fi
    [ $(($(now_s) - $(/usr/bin/stat -f %m "$f" 2>/dev/null || echo 0))) -gt $((READY + WAIT + 2 * CALL + 60)) ] || return 0
  done
  return 1
}
# Inside a run: this simulator is the run's. Its watch keeps it from the next pass on; the claim is there at once.
own() {
  [ -n "${SIM_SILENT_OWN:-}" ] && [ -d "$SIM_SILENT_OWN" ] || return 0
  : > "$SIM_SILENT_OWN/$1"
  [ ! -s "$SIM_SILENT_OWN/../watch" ] || claim "$1" "$(cat "$SIM_SILENT_OWN/../watch")"
}
is_own() { [ -n "${SIM_SILENT_OWN:-}" ] && [ -e "$SIM_SILENT_OWN/$1" ]; }
# The one rule for a simulator the caller does not own. $1 = it, $2 = a file that holds since when the caller finds it not
# silent, $3 = the caller's process. 0: silent. 1: not yet, still in its grace time (0 was posted). 2: shut down.
# 3: somebody else's live watch has it, nothing was done.
shared_rule() {
  local u="$1" loud="$2" t id since CALL=5   # short calls: the caller's own simulators wait meanwhile
  [ "$(volume "$u")" != 0 ] || { rm -f "$loud"; return 0; }
  if watched_elsewhere "$u" "$3"; then rm -f "$loud"; return 3; fi
  [ -s "$loud" ] || now_s > "$loud"
  post_zero "$u" || true; sleep 0.5
  [ "$(volume "$u")" != 0 ] || { rm -f "$loud"; return 0; }
  t="$(now_s)"; since="$(cat "$loud")"; id="$(boot_id "$u")"
  # Not at the first look either: one whose volume came back long after its boot gets a few posts too.
  [ $((t - ${id:-$since})) -ge "$GRACE" ] && [ $((t - since)) -ge $((WAIT < 20 ? WAIT : 20)) ] || return 1
  ! watched_elsewhere "$u" "$3" || return 3
  is_booted "$u" || return 1
  CAUSE="nobody watches it and it is not silent $((t - ${id:-$since}))s after its boot"; CALL="${SIM_SILENT_CALL:-30}"
  refuse "$u"; rm -f "$loud"; return 2
}

# On a Mac with a Roundhouse bridge (its state folder in NR_HOOK_STATE, or LIGHT_DIR): a record of the simulator with its
# boot and who called, so that one a finished job left on can be shut down (bridge/processes.mjs). The last caller has it.
noted() {
  local d="${LIGHT_DIR:-}" id f
  if [ -z "$d" ]; then [ -n "${NR_HOOK_STATE:-}" ] && [ -d "$NR_HOOK_STATE" ] || return 0; d="$NR_HOOK_STATE/light"; fi
  id="$(boot_id "$1")"; [ -n "$id" ] && mkdir -p "$d/jobs" 2>/dev/null || return 0
  f="$d/jobs/.new.$$"
  ( umask 077
    { printf 'state=simulator\nudid=%s\nboot=%s\nasked=%s000000\nbegan=%s\ncwd=%s\ncmd=simulator %s\nagent=%s\nsession=%s\nparent=%s\n' "$1" "$id" "$(now_s)" "$(now_s)" "$PWD" "$1" "${ROUNDHOUSE_AGENT_ID:-}" "${CLAUDE_CODE_SESSION_ID:-}" "${ROUNDHOUSE_JOB_ID:-}"
      ps -A -ww -o pid= -o ppid= -o command= 2>/dev/null | awk -v p="$PPID" '{ i = $1; up[i] = $2; sub(/^ *[0-9]+ +[0-9]+ +/, ""); say[i] = substr($0, 1, 20000) } END { while (p > 1 && (p in up) && n++ < 20) { print "chain=" p " " say[p]; p = up[p] } }'
    } > "$f" ) 2>/dev/null && mv -f "$f" "$d/jobs/sim-$1" 2>/dev/null
  return 0
}
now_one() {   # the caller's own simulator
  local rc=0
  claim "$1" $$; own "$1"
  silence "$1" || rc=$?
  case "$rc" in
    0) lock "$1"; noted "$1"; say "simulator $1 is silent (volume 0)" ;;
    2) say "simulator $1 is not booted" ;;
    *) refuse "$1" ;;
  esac
  unclaim $$
  return "$rc"
}
now_other() {   # one that was booted already and that nobody named
  local rc loud="$WATCHES/.loud.$1.$$" end told=""
  mkdir -p "$WATCHES"; end=$(($(now_s) + READY + WAIT))
  while :; do
    rc=0; shared_rule "$1" "$loud" $$ || rc=$?
    case "$rc" in
      0) say "simulator $1 is silent (volume 0)"; return 0 ;;
      2) return 1 ;;
      3) [ "$(now_s)" -lt "$end" ] || { say "simulator $1 is not silent yet; its own watch has it"; return 1; } ;;
    esac
    if is_down "$1"; then rm -f "$loud"; say "simulator $1 is not booted any more"; return 0; fi
    [ -n "$told" ] || { told=1; say "simulator $1 is not silent yet; waiting"; }
    sleep 1
  done
}
cmd_now() {
  local list u bad=0 n=0 named=$#
  if [ $# -gt 0 ]; then list="$(upper "$*")"; else list="$(booted)" || { say "simctl does not list the simulators"; return 1; }; fi
  for u in $list; do
    n=$((n + 1))
    if [ "$named" -gt 0 ] || is_own "$u"; then now_one "$u" || bad=1; else now_other "$u" || bad=1; fi
  done
  [ "$n" -gt 0 ] || say "no booted simulator"
  return "$bad"
}

cmd_boot() {
  local u
  [ $# -gt 0 ] || { echo "usage: sim-silent.sh boot <udid> [<simctl boot options>]" >&2; exit 2; }
  u="$(upper "$1")"; shift
  claim "$u" $$; own "$u"
  ! is_down "$u" || lock "$u"
  is_booted "$u" || xcrun simctl boot "$u" "$@" || is_booted "$u" || { unclaim $$; say "simulator $u did not boot"; return 1; }
  cmd_now "$u"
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
  for u in "$@"; do delete_one "$(upper "$u")" || bad=1; done
  return "$bad"
}

# Forget what the watch knew of a simulator's earlier boot. up/<udid> is named by the watch's count of its boots, so an
# old boot's waiter that returns late says nothing about the new boot.
forget() { rm -f "$1/found/$2" "$1/seen/$2" "$1/boot/$2" "$1/loud/$2"; echo x >> "$1/nth/$2"; }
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
# The watch: one pass over the booted simulators, the run's own first, then shared_rule for the others. $2 = the process
# that watches. $1 = the folder with its notes (own/<udid>: a simulator of this run; loud/<udid>: shared_rule's; found/<udid> holds the time the watch
# first saw this boot of it, boot/<udid> which boot that is, up/<udid>.<n> when the boot finished, seen/<udid> when it was
# first silent, nth/<udid> a line per earlier boot; silenced, passes, failed, back, waiters).
# A simulator that is no longer booted, or has another boot time than before, is forgotten: its next boot starts anew.
# A volume that returns while a simulator is still booting, or in the first SIM_SILENT_BOOT seconds after it has both
# finished booting and been silent, is its boot (SpringBoard publishes its volume late in the boot, perhaps after our
# first 0) and is only set to 0 again; later it counts as "came back" and fails the run.
watch_pass() {
  local dir="$1" me="$2" u v now first fin list id up rc limit others=""
  for u in $(ls "$dir/own"); do claim "$u" "$me"; done
  list="$(booted)" || return 0   # no answer: this pass checked nothing, and nobody was shut down
  for u in $(ls "$dir/found"); do
    case "$list" in *"$u"*) ;; *) forget "$dir" "$u" ;; esac
  done
  for u in $list; do
    [ -e "$dir/own/$u" ] || { others="$others $u"; continue; }
    claim "$u" "$me"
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
      limit=""
      fin="$(boot_done_at "$dir" "$u")"
      if [ -e "$dir/seen/$u" ] && [ -n "$fin" ]; then
        now="$(date +%s)"; first="$(cat "$dir/seen/$u")"
        [ "$fin" -gt "$first" ] && first="$fin"
        limit=$((WAIT < 20 ? WAIT : 20))
        if [ $((now - first)) -gt "$BOOT" ]; then echo "$u $v" >> "$dir/back"; say "simulator $u: volume came back ($v); setting 0 again"; fi
      elif [ -e "$dir/seen/$u" ]; then
        say "simulator $u is still booting: its boot set volume $v; setting 0 again"
      fi
      rc=0; silence "$u" $limit || rc=$?
      [ "$rc" -ne 2 ] || continue   # shut down or deleted meanwhile: the next pass forgets it
      if [ "$rc" -ne 0 ]; then echo "$u" >> "$dir/failed"; refuse "$u"; continue; fi
    fi
    [ -e "$dir/seen/$u" ] || { date +%s > "$dir/seen/$u"; echo "$u" >> "$dir/silenced"; }
  done
  for u in $others; do shared_rule "$u" "$dir/loud/$u" "$me" || true; done
  echo x >> "$dir/passes"
}
# The watch process. When the run itself was killed outright, it goes on while the run's command lives, then clears up.
watch_loop() {
  local dir="$1" nap="" me
  me="$(exec sh -c 'echo "$PPID"')"; echo "$me" > "$dir/watch"
  trap '[ -n "$nap" ] && kill "$nap" 2>/dev/null; unclaim "$me"; exit 0' TERM INT
  while :; do
    watch_pass "$dir" "$me"
    if ! kill -0 $$ 2>/dev/null && ! kill -0 "$(cat "$dir/child")" 2>/dev/null; then unclaim "$me"; rm -rf "$dir"; exit 0; fi
    sleep "$EVERY" >/dev/null 2>&1 & nap=$!; wait "$nap"
  done
}
# Keeps a watch alive: one that dies is replaced at once.
keep_watch() {
  local dir="$1" w="" rc
  trap 'kill -TERM "$w" 2>/dev/null; wait "$w" 2>/dev/null; exit 0' TERM INT
  while :; do
    watch_loop "$dir" & w=$!
    rc=0; wait "$w" 2>/dev/null || rc=$?
    [ "$rc" -ne 0 ] || exit 0
    say "the watch died ($rc); starting a new one"; sleep 0.2
  done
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
      install|spawn) is_udid "${3:-}" && own "$(upper "$3")" ;;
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
    [ "$rc" -ne 0 ] || { own "$a"; lock "$a"; }
    return "$rc"
  fi
  for a in "${@:3}"; do case "$a" in -*) ;; *) u="$a"; break ;; esac; done
  if is_udid "$u"; then u="$(upper "$u")"; own "$u"; set -- "$u" "$@"; else set -- "" "$@"; fi
  u="$1"; shift   # empty for a name or "booted": every booted simulator is checked then
  if [ "$how" = before ]; then
    [ -z "$u" ] || is_booted "$u" || exec "$real" "$@"   # not booted: simctl says so itself
    if [ -z "$u" ] || [ "$(volume "$u")" != 0 ]; then cmd_now ${u:+"$u"} || { say "not launched: a simulator is not silent"; return 70; }; fi
    exec "$real" "$@"
  fi
  [ -z "$u" ] || ! is_down "$u" || lock "$u"
  rc=0; "$real" "$@" || rc=$?
  [ "$rc" -ne 0 ] && [ -n "$u" ] && ! is_booted "$u" && return "$rc"   # it did not boot: nothing to silence
  cmd_now ${u:+"$u"} || return 70
  return "$rc"
}

cmd_run() {
  [ "${1:-}" = "--" ] && shift
  [ $# -gt 0 ] || { echo "usage: sim-silent.sh run -- <command...>" >&2; exit 2; }
  local dir u; dir="$(mktemp -d "${TMPDIR:-/tmp}/sim-silent.XXXXXX")"
  mkdir "$dir/seen" "$dir/found" "$dir/up" "$dir/boot" "$dir/nth" "$dir/bin" "$dir/own" "$dir/loud"; : > "$dir/silenced"; : > "$dir/passes"; : > "$dir/failed"; : > "$dir/back"; : > "$dir/waiters"
  export SIM_SILENT_OWN="$dir/own"
  for u in $(echo "$* ${SIM:-}" | grep -oE '[0-9A-Fa-f]{8}(-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}'); do own "$(upper "$u")"; done
  echo $$ > "$dir/child"   # until the command has started
  keep_watch "$dir" &
  local watch=$!
  local self; self="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
  printf '#!/bin/bash\nexec /bin/bash %q gate %q "$@"\n' "$self" "$(command -v xcrun)" > "$dir/bin/xcrun"; chmod +x "$dir/bin/xcrun"
  SIM_SILENT=1 PATH="$dir/bin:$PATH" "$@" &
  local child=$!; echo "$child" > "$dir/child"
  trap 'kill -TERM "$child" 2>/dev/null' INT TERM HUP
  local rc=0; wait "$child" || rc=$?
  # A signal ends `wait` early with the command still going: wait for it for real.
  while kill -0 "$child" 2>/dev/null; do wait "$child" || rc=$?; done
  trap - INT TERM HUP
  local dead=0; kill -TERM "$watch" 2>/dev/null || dead=1
  wait "$watch" 2>/dev/null
  if [ "$dead" -eq 1 ]; then u="$(cat "$dir/watch")"; [ "$(ps -o ppid= -p "$u" 2>/dev/null | tr -d ' ')" != 1 ] || kill -TERM "$u" 2>/dev/null; fi
  watch_pass "$dir" $$; unclaim $$   # the last word: what is still booted is silent now
  local passes seen failed back
  passes="$(wc -l < "$dir/passes" | tr -d ' ')"; seen="$(sort -u "$dir/silenced" | wc -l | tr -d ' ')"
  failed="$(sort -u "$dir/failed" | wc -l | tr -d ' ')"; back="$(wc -l < "$dir/back" | tr -d ' ')"
  local w; for w in $(cat "$dir/waiters"); do kill "$w" 2>/dev/null; done   # bootstatus waiters still going
  rm -rf "$dir"
  if [ "$dead" -eq 1 ]; then say "NOT SURE: the watch was killed before the command ended"; exit 70; fi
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
