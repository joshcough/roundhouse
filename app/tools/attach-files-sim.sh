#!/bin/bash
# Story #277: AttachFilesUITests on a SILENT simulator. Puts four sample files in the simulator's Files ("On My iPhone" /
# "On My iPad"): a picture, a PDF, a text file and a 12 MB file over the 10 MB limit; then runs the test (tools/uitest.sh:
# the StubBridge, volume 0). Screenshots are attachments in the printed .xcresult.
#   tools/attach-files-sim.sh                 a booted iPhone, else the first available one (tools/pick-sim.sh)
#   SIM=<udid> tools/attach-files-sim.sh      that simulator (an iPad, say)
set -eo pipefail
cd "$(dirname "$0")/../App"
source ../tools/pick-sim.sh
../../tools/sim-silent.sh boot "$SIM"   # volume 0 before the boot begins
xcrun simctl bootstatus "$SIM" -b >/dev/null
../../tools/sim-silent.sh now "$SIM"
store="$(xcrun simctl get_app_container "$SIM" com.apple.DocumentsApp groups | awk -F'\t' '$1 == "group.com.apple.FileProvider.LocalStorage" {print $2}')"
[ -n "$store" ] || { echo "no Files storage on $SIM" >&2; exit 1; }
d="$store/File Provider Storage"; mkdir -p "$d"
printf '%%PDF-1.4\n%% a small test PDF\n%%%%EOF\n' > "$d/Q3 report (final).pdf"
printf 'hello notes\n' > "$d/notes.txt"
head -c 12000000 /dev/zero > "$d/big-video.mov"
# a 2x2 PNG
printf '\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x02\x00\x00\x00\x02\x08\x02\x00\x00\x00\xfd\xd4\x9as\x00\x00\x00\x16IDATx\x9cc\xf8\xcf\xc0\xf0\x9f\x81\xe1?\x03\xc3\x7f\x06\x00\x1f\xf6\x05\xfb\xf0\x0e\x1b\x9a\x00\x00\x00\x00IEND\xaeB`\x82' > "$d/photo.png"
sips -z 300 400 "$d/photo.png" --out "$d/photo.png" >/dev/null   # big enough to see in a bubble
exec ../tools/uitest.sh AttachFilesUITests
