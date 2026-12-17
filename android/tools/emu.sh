#!/bin/sh
# A SILENT Android emulator for Roundhouse (docs/android.md): no audio device at all (-no-audio, and the AVD made with
# hw.audioOutput=no), headless, one at a time. Never start an emulator any other way on a Mac someone works at.
#   android/tools/emu.sh start phone|tablet   make the AVD if missing, boot it, wait, print its serial
#   android/tools/emu.sh stop                 shut the running emulator down
set -eu
SDK="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
ADB="$SDK/platform-tools/adb"
IMAGE="system-images;android-36;google_apis;arm64-v8a"
running() { "$ADB" devices | awk 'NR>1 && /^emulator-/ {print $1}'; }

case "${1:-}" in
  start)
    kind="${2:-phone}"
    case "$kind" in
      phone) device="pixel_7" ;;
      tablet) device="pixel_tablet" ;;
      *) echo "emu.sh: phone or tablet" >&2; exit 2 ;;
    esac
    [ -z "$(running)" ] || { echo "emu.sh: an emulator already runs ($(running)): one at a time; stop it first" >&2; exit 1; }
    avd="roundhouse-$kind"
    if [ ! -d "$HOME/.android/avd/$avd.avd" ]; then
      if [ -z "${JAVA_HOME:-}" ]; then for j in /opt/homebrew/opt/openjdk@21 /usr/local/opt/openjdk@21; do [ -d "$j" ] && JAVA_HOME="$j" && break; done; fi
      export JAVA_HOME
      echo no | "$(ls -d "$SDK"/cmdline-tools/*/bin | head -1)/avdmanager" create avd -n "$avd" -k "$IMAGE" -d "$device" >/dev/null
    fi
    cfg="$HOME/.android/avd/$avd.avd/config.ini"
    # no sound device, whatever the emulator's defaults are
    for k in hw.audioOutput hw.audioInput; do
      if grep -q "^$k" "$cfg"; then sed -i '' "s/^$k.*/$k=no/" "$cfg"; else echo "$k=no" >> "$cfg"; fi
    done
    grep -q "^hw.audioOutput=no" "$cfg" || { echo "emu.sh: could not turn the AVD's audio off: not starting" >&2; exit 1; }
    nohup "$SDK/emulator/emulator" -avd "$avd" -no-audio -no-window -no-boot-anim -no-snapshot-save >"${TMPDIR:-/tmp}/roundhouse-emu.log" 2>&1 &
    "$ADB" wait-for-device
    until [ "$("$ADB" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = "1" ]; do sleep 2; done
    running
    ;;
  stop)
    for s in $(running); do "$ADB" -s "$s" emu kill >/dev/null 2>&1 || true; done
    ;;
  *) echo "usage: emu.sh start phone|tablet | stop" >&2; exit 2 ;;
esac
