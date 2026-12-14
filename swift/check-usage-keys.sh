#!/bin/bash
# Fails when Swift code uses a privacy-gated API whose usage string the app's Info.plist (or project.yml) lacks.
# iOS kills the app (TCC SIGABRT) at the first such use: Roundhouse #11 and another app (msg #538) both crashed on the
# relay pairing, which signs with a Face ID key (PhoneRelay.swift, .biometryCurrentSet), for want of NSFaceIDUsageDescription.
#
# This file travels with swift/ into every app's vendor/BridgeChat, so each app runs its own copy:
#   vendor/BridgeChat/check-usage-keys.sh <Info.plist|project.yml>... [-- <more swift source dirs>...]
# It always scans this package's Sources (next to this script); dirs after -- are scanned too (the app's own code).
# A key counts when any given file sets it to a non-empty value (plist <key>K</key><string>…</string>, or yaml `K: …`).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
files=(); dirs=("$here/Sources"); seen_sep=0
for a in "$@"; do
  if [ "$a" = "--" ]; then seen_sep=1; elif [ "$seen_sep" = 1 ]; then dirs+=("$a"); else files+=("$a"); fi
done
[ "${#files[@]}" -gt 0 ] || { echo "usage: $0 <Info.plist|project.yml>... [-- <swift source dir>...]" >&2; exit 2; }
for f in "${files[@]}"; do [ -f "$f" ] || { echo "check-usage-keys: no such file $f" >&2; exit 2; }; done

# key|extended regex of the Swift that needs it (the same list as roundhouse tests/app-project.test.mjs)
rules=(
  'NSFaceIDUsageDescription|\.biometry(CurrentSet|Any)\b|\bLAContext\b|\.userPresence\b'
  'NSCameraUsageDescription|\bAVCaptureDevice\b|\bUIImagePickerController\b'
  'NSMicrophoneUsageDescription|\bAVAudioEngine\b|\brequestRecordPermission\b|\bAVAudioApplication\b'
  'NSSpeechRecognitionUsageDescription|\bSFSpeechRecognizer\b'
)

has_key() { # key
  local f
  for f in "${files[@]}"; do
    grep -Eq "^[[:space:]]*$1:[[:space:]]*[^[:space:]]" "$f" && return 0
    tr '\n' ' ' < "$f" | grep -Eq "<key>$1</key>[[:space:]]*<string>[^<[:space:]]" && return 0
  done
  return 1
}

fail=0
for r in "${rules[@]}"; do
  key="${r%%|*}"; re="${r#*|}"
  users=$(grep -rlE --include='*.swift' "$re" "${dirs[@]}" 2>/dev/null || true)
  [ -n "$users" ] || continue
  if ! has_key "$key"; then
    echo "MISSING $key in ${files[*]}: iOS kills the app at the first use. Used by:" >&2
    sed 's/^/  /' <<<"$users" >&2
    fail=1
  fi
done
[ "$fail" = 0 ] && echo "ok: every privacy-gated API used has its usage string (${files[*]})"
exit $fail
