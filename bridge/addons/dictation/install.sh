#!/bin/bash
# bridge/addons/dictation/install.sh (also run as bridge/transcribe/install.sh) — the dictation engine for POST /v1/transcribe (docs/transcribe.md): Homebrew's
# whisper.cpp (whisper-server) plus two model files under ~/.roundhouse-bridge/transcribe/. Optional: a bridge
# without it answers 503 and the apps keep Apple's on-device text.
#
#   bridge/transcribe/install.sh           show what will be downloaded (with sizes), ask y/N, install, verify sha256
#   bridge/transcribe/install.sh --yes     the same without the question
#   bridge/transcribe/install.sh --q5      the smaller model (ggml-large-v3-turbo-q5_0.bin, ~0.55 GB) instead of the full one
#   bridge/transcribe/install.sh --check   what is there; exit 1 with the fix otherwise
#   bridge/transcribe/install.sh --update  the same steps again (each skips a file that is there with the right sha256)
#   bridge/transcribe/install.sh --remove  delete the model files. whisper.cpp stays (brew uninstall whisper.cpp); your
#                                          words.txt and kept clips stay unless --data is given too
#   --json                                 as the bridge runs it from Settings > Add-ons (docs/add-ons.md "Installing"):
#                                          no question, progress as `ADDON {"step": …, "pct": …}` lines, then
#                                          `ADDON {"done": true}` or `ADDON {"error": "…"}`
#
# The bridge finds the engine at the next request: no restart. Keeping clips for the bench is a separate opt-in: the
# add-on's "Recordings kept for accuracy tests" setting (or BRIDGE_TRANSCRIBE_KEEP=50 in the bridge's launchd plist).
set -euo pipefail
STATE="${BRIDGE_STATE_DIR:-$HOME/.roundhouse-bridge}"
# the state folder under its name before the rename: moved once when the new one is missing (and said)
if [ -z "${BRIDGE_STATE_DIR:-}" ] && [ ! -e "$STATE" ] && [ -d "$HOME/.night-roll-bridge" ]; then
  mv "$HOME/.night-roll-bridge" "$STATE" && echo "transcribe: moved ~/.night-roll-bridge to ~/.roundhouse-bridge (the name changed with the rename to Roundhouse)"
fi
DIR="${ADDON_DATA_DIR:-${BRIDGE_TRANSCRIBE_DIR:-$STATE/transcribe}}"
HF="https://huggingface.co"
FULL_NAME="ggml-large-v3-turbo.bin"; FULL_URL="$HF/ggerganov/whisper.cpp/resolve/main/$FULL_NAME"
FULL_BYTES=1624555275; FULL_SHA=1fc70f774d38eb169993ac391eea357ef47c88757ef72ee5943879b7e8e2bc69
Q5_NAME="ggml-large-v3-turbo-q5_0.bin"; Q5_URL="$HF/ggerganov/whisper.cpp/resolve/main/$Q5_NAME"
VAD_NAME="ggml-silero-v5.1.2.bin"; VAD_URL="$HF/ggml-org/whisper-vad/resolve/main/$VAD_NAME"
VAD_BYTES=885098; VAD_SHA=29940d98d42b91fbd05ce489f3ecf7c72f0a42f027e4875919a28fb4c04ea2cf
YES=0; Q5=0; CHECK=0; JSON=0; REMOVE=0; DATA=0
for a in "$@"; do case "$a" in --yes|-y) YES=1;; --q5) Q5=1;; --check) CHECK=1;; --json) JSON=1; YES=1;; --update) ;; --remove) REMOVE=1;; --data) DATA=1;; *) echo "unknown option $a"; exit 2;; esac; done
addon() { /usr/bin/python3 -c 'import json,sys; d={sys.argv[1]: (True if sys.argv[2]=="true" else sys.argv[2])}
if len(sys.argv) > 3: d["pct"]=float(sys.argv[3])
print("ADDON " + json.dumps(d), flush=True)' "$@"; }
step() { if [ "$JSON" = 1 ]; then addon step "$@"; fi; } # words [pct]
fail() { if [ "$JSON" = 1 ]; then addon error "$1"; else echo "$1"; fi; exit 1; }

server_bin() { command -v whisper-server 2>/dev/null || { [ -x /opt/homebrew/bin/whisper-server ] && echo /opt/homebrew/bin/whisper-server; } || true; }
sha_of() { shasum -a 256 "$1" | awk '{print $1}'; }
human() { awk -v b="$1" 'BEGIN { if (b >= 1e9) printf "%.2f GB", b/1e9; else if (b >= 1e6) printf "%.1f MB", b/1e6; else printf "%.0f KB", b/1e3 }'; }

if [ "$REMOVE" = 1 ]; then
  step "Removing the speech model"
  rm -f "$DIR/$FULL_NAME" "$DIR/$Q5_NAME" "$DIR/$VAD_NAME" "$DIR"/ggml-*.part
  if [ "$DATA" = 1 ]; then rm -rf "$DIR/clips" "$DIR/words.txt"; echo "transcribe: words.txt and the kept clips were removed too"; fi
  [ -z "$(server_bin)" ] || echo "transcribe: whisper.cpp was left installed ($(server_bin)); brew uninstall whisper.cpp removes it"
  echo "transcribe: removed"
  if [ "$JSON" = 1 ]; then addon done true; fi
  exit 0
fi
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
  [ -n "$MODEL_SHA" ] && [ -n "$MODEL_BYTES" ] || fail "could not read $Q5_NAME's sha256 from the Hugging Face listing; not downloading"
else
  MODEL_NAME="$FULL_NAME"; MODEL_URL="$FULL_URL"; MODEL_SHA="$FULL_SHA"; MODEL_BYTES="$FULL_BYTES"
fi

[ -n "$(server_bin)" ] || command -v brew >/dev/null || fail "Homebrew is needed to install whisper.cpp (https://brew.sh)"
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

[ -n "$(server_bin)" ] || { step "Installing whisper.cpp with Homebrew" 0.02; brew install whisper.cpp; }
mkdir -p "$DIR"; chmod 700 "$DIR"
fetch() { # name url bytes sha
  local f="$DIR/$1"
  if [ -f "$f" ] && [ "$(stat -f %z "$f")" = "$3" ] && [ "$(sha_of "$f")" = "$4" ]; then echo "$1: already here, sha256 OK"; return; fi
  echo "$1: downloading $(human "$3")"
  if [ "$JSON" = 1 ]; then # progress: the part file's size, said every few seconds
    step "Downloading $5" 0.05
    curl -fsSL --retry 3 -C - -o "$f.part" "$2" &
    local pid=$!
    while kill -0 "$pid" 2>/dev/null; do
      sleep 3
      addon step "Downloading $5" "$(stat -f %z "$f.part" 2>/dev/null | awk -v t="$3" '{ p = 0.05 + 0.85 * $1 / t; if (p > 0.9) p = 0.9; printf "%.2f", p }')"
    done
    wait "$pid" || fail "$1: the download failed; press Install again to go on from where it stopped"
  else
    curl -fL --retry 3 -C - -o "$f.part" "$2"
  fi
  [ "$(stat -f %z "$f.part")" = "$3" ] || fail "$1: size $(stat -f %z "$f.part") is not $3; kept as $f.part"
  step "Checking $5" 0.92
  [ "$(sha_of "$f.part")" = "$4" ] || { rm -f "$f.part"; fail "$1: sha256 does not match $4; removed"; }
  mv "$f.part" "$f"; chmod 600 "$f"; echo "$1: sha256 OK"
}
fetch "$VAD_NAME" "$VAD_URL" "$VAD_BYTES" "$VAD_SHA" "the voice detection model"
fetch "$MODEL_NAME" "$MODEL_URL" "$MODEL_BYTES" "$MODEL_SHA" "the speech model"
if [ ! -f "$DIR/words.txt" ]; then
  printf '%s\n' "# Your own words, so dictation writes them right: one a line. They stay on this Mac and in your own app." \
    "#   Acme Notes                    a word or name to expect" \
    "#   ack me notes => Acme Notes    what dictation writes for it, and what you mean" "# More: docs/transcribe.md, \"Your own words\"." > "$DIR/words.txt"
  chmod 600 "$DIR/words.txt"; echo "words.txt: ready for your own words"
fi
echo "transcribe: installed. The bridge finds it on the next request (no restart)."
if [ "$JSON" = 1 ]; then addon done true; fi
