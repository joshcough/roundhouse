#!/bin/bash
# tools/hands-free-replay.sh (to-do #3255): when does hands-free think that a sentence is over? Test speech made with `say -o`
# (files only, nothing is played) goes through the app's own path as an iPad's microphone would give it (7 channels, 48 kHz,
# 100 ms at a time), in a quiet, a normal and a loud room. Prints how long after the last word the sentence ended, and which
# words were heard. No microphone, no permission, no sound. Needs macOS 26 with Apple's English dictation model. About 2 minutes.
set -euo pipefail
cd "$(dirname "$0")/.."
DIR=$(mktemp -d "${TMPDIR:-/tmp}/hands-free-replay.XXXXXX")
trap 'rm -f "$DIR"/*.aiff "$DIR"/texts.json; rmdir "$DIR"' EXIT
say -v Samantha -o "$DIR/test.aiff" "testing testing one two three"
say -v Samantha -o "$DIR/ask.aiff" "What is the state of the build, and is anything waiting for me?"
say -v Samantha -r 130 -o "$DIR/slow.aiff" "Please open the settings page [[slnc 500]] and then show me the list of workers that finished this morning."
cat > "$DIR/texts.json" <<'J'
{"test": "testing testing 123", "ask": "What is the state of the build, and is anything waiting for me?",
 "slow": "Please open the settings page and then show me the list of workers that finished this morning."}
J
NR_HANDSFREE_REPLAY="$DIR" swift test --package-path swift --filter HandsFreeReplayTests | grep -E "REPLAY|heard:|error:|skipped|Executed"
