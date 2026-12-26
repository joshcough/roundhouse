#!/bin/bash
# tools/dictation-replay.sh [seconds] (to-do #2728): does dictation lose words? Test speech made with `say -o` (files only,
# nothing is played) goes through the app's own path (SpeechDictation, the live engine) as a microphone would hear it, at real
# speed: a person who talks 50 ms after the tap on Speak and taps Stop on the last word, pauses of 1, 2 and 4 seconds, and a
# message of 62 seconds. Prints the words lost and doubled in each. No microphone, no permission, no sound. Needs macOS 26
# with Apple's English dictation model (it skips without). About 4 minutes.
#   seconds   the engine takes this much longer to load, as on an iPad (default 0.6)
#   DICTATION_ONLY=pack,short   only these clips
#   DICTATION_WORDS=<file>   your own words, one a line (absolute path), as the app has them from your Mac
set -euo pipefail
cd "$(dirname "$0")/.."
DIR=$(mktemp -d "${TMPDIR:-/tmp}/dictation-replay.XXXXXX")
trap 'rm -f "$DIR"/*.aiff "$DIR"/texts.json; rmdir "$DIR"' EXIT
: > "$DIR/lines"
clip() { say -v Samantha -o "$DIR/$1.aiff" "$2"; printf '%s\t%s\n' "$1" "$2" >> "$DIR/lines"; }
clip pack "I don't wanna buy a pack."
clip short "Not yet, please wait until tomorrow."
clip pause1 "Please open the settings page. [[slnc 1000]] Then show me the list of workers."
clip pause2 "I do not want the blue button. [[slnc 2000]] Never put it back on the front page."
clip pause4 "The first picture is wrong. [[slnc 4000]] Do not send it to anybody before Friday."
clip long "I do not think we should ship this today. The board looks good on the big screen, but on the small screen the bottom row is still cut off. When I turn the tablet around, the list jumps back to the top and I have to find my place again. [[slnc 1500]] Please fix that first. After that, I want you to look at the sound. It starts too late when I press play, and sometimes it does not start at all. I tried it three times this morning and it failed twice. [[slnc 2000]] Then there is the question about the pictures. I like the green one, not the red one. Do not throw the red one away, just keep it in the folder for later. My daughter wants to see both of them on Sunday. [[slnc 1000]] One more thing. The message about the update came at two in the morning, and nobody needs that. Send it after breakfast, or do not send it at all. [[slnc 2500]] If you have time left, write down what you changed, so that I can read it on the train. I do not need the details, only what is different for me. That is everything for now, thank you."
node -e 'const fs = require("fs"), [from, to] = process.argv.slice(1);
fs.writeFileSync(to, JSON.stringify(Object.fromEntries(fs.readFileSync(from, "utf8").trim().split("\n").map(l => l.split("\t")).map(([n, t]) => [n, t.replace(/\[\[.*?\]\]/g, "")]))))' "$DIR/lines" "$DIR/texts.json"
rm "$DIR/lines"
NR_DICTATION_REPLAY="$DIR" NR_DICTATION_SLOW="${1:-0.6}" NR_DICTATION_ONLY="${DICTATION_ONLY:-}" NR_DICTATION_WORDS="${DICTATION_WORDS:-}" swift test --package-path swift --filter DictationReplayTests | grep -E "REPLAY|heard:|at Stop:|error:|skipped"
