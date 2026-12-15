#!/bin/bash
# bridge/addons/dictation/install.sh (also run as bridge/transcribe/install.sh) — the dictation engine for POST /v1/transcribe (docs/transcribe.md): Homebrew's
# whisper.cpp (whisper-server) plus two model files under ~/.roundhouse-bridge/transcribe/. Optional: a bridge
# without it answers 503 and the apps keep Apple's on-device text.
#
#   bridge/transcribe/install.sh           show what will be downloaded (with sizes), ask y/N, install, verify sha256
#   bridge/transcribe/install.sh --yes     the same without the question
#   bridge/transcribe/install.sh --q5      the smaller model (ggml-large-v3-turbo-q5_0.bin, ~0.55 GB) instead of the full one
#   bridge/transcribe/install.sh --check   what is there; exit 1 with the fix otherwise
#
# After it: launchctl kickstart -k gui/$(id -u)/com.roundhouse.bridge (the bridge reads installed() at each request,
# so a restart is only needed for the startup line). Keeping clips for the bench is a separate opt-in:
# BRIDGE_TRANSCRIBE_KEEP=50 in the bridge's launchd plist.
set -euo pipefail
STATE="${BRIDGE_STATE_DIR:-$HOME/.roundhouse-bridge}"
# the state folder under its name before the rename: moved once when the new one is missing (and said)
if [ -z "${BRIDGE_STATE_DIR:-}" ] && [ ! -e "$STATE" ] && [ -d "$HOME/.night-roll-bridge" ]; then
  mv "$HOME/.night-roll-bridge" "$STATE" && echo "transcribe: moved ~/.night-roll-bridge to ~/.roundhouse-bridge (the name changed with the rename to Roundhouse)"
fi
DIR="${BRIDGE_TRANSCRIBE_DIR:-$STATE/transcribe}"
HF="https://huggingface.co"
FULL_NAME="ggml-large-v3-turbo.bin"; FULL_URL="$HF/ggerganov/whisper.cpp/resolve/main/$FULL_NAME"
FULL_BYTES=1624555275; FULL_SHA=1fc70f774d38eb169993ac391eea357ef47c88757ef72ee5943879b7e8e2bc69
Q5_NAME="ggml-large-v3-turbo-q5_0.bin"; Q5_URL="$HF/ggerganov/whisper.cpp/resolve/main/$Q5_NAME"
VAD_NAME="ggml-silero-v5.1.2.bin"; VAD_URL="$HF/ggml-org/whisper-vad/resolve/main/$VAD_NAME"
VAD_BYTES=885098; VAD_SHA=29940d98d42b91fbd05ce489f3ecf7c72f0a42f027e4875919a28fb4c04ea2cf
YES=0; Q5=0; CHECK=0
for a in "$@"; do case "$a" in --yes|-y) YES=1;; --q5) Q5=1;; --check) CHECK=1;; *) echo "unknown option $a"; exit 2;; esac; done

server_bin() { command -v whisper-server 2>/dev/null || { [ -x /opt/homebrew/bin/whisper-server ] && echo /opt/homebrew/bin/whisper-server; } || true; }
sha_of() { shasum -a 256 "$1" | awk '{print $1}'; }
human() { awk -v b="$1" 'BEGIN { if (b >= 1e9) printf "%.2f GB", b/1e9; else if (b >= 1e6) printf "%.1f MB", b/1e6; else printf "%.0f KB", b/1e3 }'; }

if [ "$CHECK" = 1 ]; then
  ok=1
  b="$(server_bin)"; [ -n "$b" ] && echo "engine: $b" || { echo "engine: whisper-server not found"; ok=0; }
  if [ -f "$DIR/$FULL_NAME" ] || [ -f "$DIR/$Q5_NAME" ]; then ls -l "$DIR"/ggml-large-v3-turbo*.bin; else echo "model: none in $DIR"; ok=0; fi
  [ -f "$DIR/$VAD_NAME" ] && echo "vad: $DIR/$VAD_NAME" || { echo "vad: $VAD_NAME missing"; ok=0; }
  [ "$ok" = 1 ] && echo "transcribe: OK" || { echo "fix: bridge/transcribe/install.sh"; exit 1; }
  exit 0
fi

# The Q5 model's sha256 is not pinned here: it is read from the Hugging Face listing (the file's LFS oid) before the
# download and the file is checked against that.
if [ "$Q5" = 1 ]; then
  MODEL_NAME="$Q5_NAME"; MODEL_URL="$Q5_URL"
  meta="$(curl -fsSL "$HF/api/models/ggerganov/whisper.cpp/tree/main" || true)"
  MODEL_SHA="$(printf '%s' "$meta" | /usr/bin/python3 -c 'import json,sys
for f in json.load(sys.stdin):
    if f.get("path")=="'"$Q5_NAME"'": print(f["lfs"]["oid"]); break' 2>/dev/null || true)"
  MODEL_BYTES="$(printf '%s' "$meta" | /usr/bin/python3 -c 'import json,sys
for f in json.load(sys.stdin):
    if f.get("path")=="'"$Q5_NAME"'": print(f["lfs"]["size"]); break' 2>/dev/null || true)"
  [ -n "$MODEL_SHA" ] && [ -n "$MODEL_BYTES" ] || { echo "could not read $Q5_NAME's sha256 from the Hugging Face listing; not downloading"; exit 1; }
else
  MODEL_NAME="$FULL_NAME"; MODEL_URL="$FULL_URL"; MODEL_SHA="$FULL_SHA"; MODEL_BYTES="$FULL_BYTES"
fi

command -v brew >/dev/null || { echo "Homebrew is needed (https://brew.sh)"; exit 1; }
echo "This installs the dictation engine for the bridge. It will download:"
echo
if [ -n "$(server_bin)" ]; then echo "  whisper.cpp       already installed ($(server_bin))"
else
  echo "  Homebrew formula whisper.cpp and the parts it needs that are not here yet:"
  missing="$( (echo whisper.cpp; brew deps whisper.cpp) | while read -r f; do brew list --versions "$f" >/dev/null 2>&1 || echo "$f"; done)"
  for f in $missing; do
    sz="$(brew info --json=v2 "$f" 2>/dev/null | /usr/bin/python3 -c 'import json,sys
d=json.load(sys.stdin)["formulae"][0]; b=d.get("bottle",{}).get("stable",{}).get("files",{})
import platform; print(next((v.get("size","") for k,v in b.items() if k.startswith("arm64")), ""))' 2>/dev/null || true)"
    echo "    $f ${sz:+($(human "$sz"))}"
  done
  echo "    (sizes from brew's bottle listing; brew fetch prints the exact ones as it goes)"
fi
need() { [ -f "$DIR/$1" ] && [ "$(stat -f %z "$DIR/$1")" = "$2" ] && echo "  $1  already here" || echo "  $1  $(human "$2")  from $3"; }
need "$MODEL_NAME" "$MODEL_BYTES" "$MODEL_URL"
need "$VAD_NAME" "$VAD_BYTES" "$VAD_URL"
echo
echo "Into: $DIR (folder mode 0700). Nothing else is downloaded; no Python packages."
if [ "$YES" != 1 ]; then read -r -p "Go ahead? [y/N] " a; case "$a" in y|Y|yes) ;; *) echo "nothing done"; exit 1;; esac; fi

[ -n "$(server_bin)" ] || brew install whisper.cpp
mkdir -p "$DIR"; chmod 700 "$DIR"
fetch() { # name url bytes sha
  local f="$DIR/$1"
  if [ -f "$f" ] && [ "$(stat -f %z "$f")" = "$3" ] && [ "$(sha_of "$f")" = "$4" ]; then echo "$1: already here, sha256 OK"; return; fi
  echo "$1: downloading $(human "$3")"
  curl -fL --retry 3 -C - -o "$f.part" "$2"
  [ "$(stat -f %z "$f.part")" = "$3" ] || { echo "$1: size $(stat -f %z "$f.part") is not $3; kept as $f.part"; exit 1; }
  [ "$(sha_of "$f.part")" = "$4" ] || { echo "$1: sha256 does not match $4; removed"; rm -f "$f.part"; exit 1; }
  mv "$f.part" "$f"; chmod 600 "$f"; echo "$1: sha256 OK"
}
fetch "$MODEL_NAME" "$MODEL_URL" "$MODEL_BYTES" "$MODEL_SHA"
fetch "$VAD_NAME" "$VAD_URL" "$VAD_BYTES" "$VAD_SHA"
if [ ! -f "$DIR/words.txt" ]; then
  printf '%s\n' "# Words the bridge adds to every dictation prompt (one per line), after the app's own." \
    "# Setup words live here so store binaries never carry them." "Front Desk" "Worker" "Tailscale" "Blue Moon" "Kubernetes" > "$DIR/words.txt"
  chmod 600 "$DIR/words.txt"; echo "words.txt: seeded"
fi
echo "transcribe: installed — restart the bridge: launchctl kickstart -k gui/\$(id -u)/com.roundhouse.bridge"
