#!/bin/zsh
# bridge/addons/write-part/install.sh (also run as bridge/parts/install.sh) — the note-model engine for Write part
# (docs/parts.md; optional: without it the Claude writers still work). The bridge runs it as a background job from
# Settings > Add-ons (docs/add-ons.md "Installing"); it also runs by hand. The bridge reads <state>/parts/engine.json
# {py, repo, weights} on its own (BRIDGE_PARTS_PY/BRIDGE_PARTS_SCRIPT override).
#
#   install.sh --link DIR   point at an existing setup (DIR/venv, DIR/anticipation, DIR/weights/music-medium-800k):
#                           no second 2.3 GB copy
#   install.sh              build a venv + clone + weights under <state>/parts/ (needs ~3 GB and the network)
#   install.sh --check      python / torch / transformers versions, MPS, weights + clone; exit 1 with the fix
#   install.sh --update     the same steps again (each skips what is there; pip brings the pinned packages up to date)
#   install.sh --remove     delete what the install put under <state>/parts/ (venv, clone, weights). A linked setup is
#                           left where it is: only engine.json goes. --data also deletes the job folders (the takes).
#   --json                  with any of the above: progress as `ADDON {"step": …, "pct": …}` lines, then
#                           `ADDON {"done": true}` or `ADDON {"error": "…"}`; installs Python with Homebrew when no
#                           usable one is there instead of stopping
#
# Every install ends with the selftest: a built-in two-part toy (nobody's song), one take, under taskpolicy -c utility.
set -eu
STATE="${BRIDGE_STATE_DIR:-$HOME/.roundhouse-bridge}"
PARTS="${ADDON_DATA_DIR:-${BRIDGE_PARTS_DIR:-$STATE/parts}}"
ENGINE="$PARTS/engine.json"
HERE="$(cd "$(dirname "$0")" && pwd)"
SCRIPT="$HERE/note_model.py"
REPO_URL="https://github.com/jthickstun/anticipation.git"
WEIGHTS_ID="stanford-crfm/music-medium-800k"
WEIGHTS_KB=2300000
JSON=0; MODE=install; LINK=""; DATA=0
while [ $# -gt 0 ]; do
  case "$1" in
    --json) JSON=1 ;; --update) MODE=install ;; --remove) MODE=remove ;; --data) DATA=1 ;; --check) MODE=check ;;
    --link) MODE=link; LINK="${2:-}"; [ -n "$LINK" ] || { echo "usage: install.sh --link DIR"; exit 2; }; shift ;;
    *) echo "usage: install.sh [--link DIR | --check | --update | --remove [--data]] [--json]"; exit 2 ;;
  esac
  shift
done
free_gb() { df -g / | awk 'NR==2 {print $4}'; }
field() { /usr/bin/python3 -c "import json,sys; print(json.load(open(sys.argv[1]))[sys.argv[2]])" "$ENGINE" "$1"; }
addon() { /usr/bin/python3 -c 'import json,sys; d={sys.argv[1]: (True if sys.argv[2]=="true" else sys.argv[2])}
if len(sys.argv) > 3 and sys.argv[3]: d["pct"]=float(sys.argv[3])
print("ADDON " + json.dumps(d), flush=True)' "$@"; }
step() { if [ "$JSON" = 1 ]; then addon step "$@"; else echo "parts: $1"; fi; } # words [pct]
fail() { if [ "$JSON" = 1 ]; then addon error "$1"; else echo "parts: $1"; fi; exit 1; }
finish() { if [ "$JSON" = 1 ]; then addon done true; fi; }
# The Python the venv is built from: BRIDGE_PARTS_PYTHON, else Homebrew's 3.13, 3.12 or 3.11 (the versions torch and
# the pinned transformers are known to install on). With --json and Homebrew, a missing one is installed.
find_python() {
  for p in "${BRIDGE_PARTS_PYTHON:-}" /opt/homebrew/bin/python3.13 /opt/homebrew/bin/python3.12 /opt/homebrew/bin/python3.11 /usr/local/bin/python3.13 /usr/local/bin/python3.12; do
    [ -n "$p" ] && [ -x "$p" ] && { echo "$p"; return 0; }
  done
  return 1
}

run_py() { # $1.. = note_model.py flags, with the engine's env
  env -i PATH=/usr/bin:/bin HOME="$HOME" TMPDIR="${TMPDIR:-/tmp}" HF_HUB_OFFLINE=1 PYTORCH_ENABLE_MPS_FALLBACK=1 OMP_NUM_THREADS=4 \
    NR_PARTS_REPO="$(field repo)" NR_PARTS_WEIGHTS="$(field weights)" "$@"
}

check() {
  [ -f "$ENGINE" ] || { echo "parts: no $ENGINE — run bridge/parts/install.sh (or --link DIR)"; return 1; }
  local py; py="$(field py)"
  [ -x "$py" ] || { echo "parts: python $py is missing — rerun bridge/parts/install.sh"; return 1; }
  [ -f "$SCRIPT" ] || { echo "parts: $SCRIPT missing"; return 1; }
  if run_py "$py" -I "$SCRIPT" --check; then echo "parts: OK ($(free_gb) GB free)"; else echo "fix: bridge/parts/install.sh"; return 1; fi
}

selftest() {
  local tmp; tmp="$(mktemp -d)"
  echo "parts: selftest (a toy two-part input, one take, under taskpolicy -c utility)"
  if run_py /usr/sbin/taskpolicy -c utility "$(field py)" -I "$SCRIPT" --selftest --out "$tmp" > "$tmp/out.jsonl" 2> "$tmp/err.log"; then
    tail -1 "$tmp/err.log"; rm -rf "$tmp"
  else
    echo "parts: selftest FAILED"; tail -6 "$tmp/err.log"; rm -rf "$tmp"; return 1
  fi
}

write_engine() { # py repo weights
  mkdir -p "$PARTS"
  /usr/bin/python3 -c "import json,sys; json.dump({'py': sys.argv[1], 'repo': sys.argv[2], 'weights': sys.argv[3]}, open(sys.argv[4] + '.tmp', 'w'))" "$1" "$2" "$3" "$ENGINE"
  mv "$ENGINE.tmp" "$ENGINE"
  echo "parts: wrote $ENGINE"
}

# The weights: 2.3 GB in one call. With --json its progress is the folder's size, said every few seconds.
download_weights() {
  local w="$PARTS/weights/music-medium-800k"
  "$PARTS/venv/bin/python" -c "import sys; from huggingface_hub import snapshot_download; snapshot_download(sys.argv[1], local_dir=sys.argv[2])" "$WEIGHTS_ID" "$w" &
  local pid=$!
  while kill -0 "$pid" 2>/dev/null; do
    sleep 5
    if [ "$JSON" = 1 ]; then
      addon step "Downloading the note model" "$(du -sk "$w" 2>/dev/null | awk -v t="$WEIGHTS_KB" '{ k = $1 } END { p = 0.45 + 0.4 * k / t; if (p > 0.85) p = 0.85; printf "%.2f", p }')" || true # no folder yet: 0.45
    fi
  done
  wait "$pid"
}

remove() {
  step "Removing the note model"
  local py=""; [ -f "$ENGINE" ] && py="$(field py 2>/dev/null || true)"
  case "$py" in
    ""|"$PARTS"/*) rm -rf "$PARTS/venv" "$PARTS/anticipation" "$PARTS/weights" ;;
    *) echo "parts: the linked setup at $(dirname "$(dirname "$(dirname "$py")")") was left as it is" ;;
  esac
  rm -f "$ENGINE" "$ENGINE.tmp"
  if [ "$DATA" = 1 ]; then
    find "$PARTS" -mindepth 1 -maxdepth 1 -type d -name '[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]-[0-9][0-9][0-9][0-9][0-9][0-9]-*' -exec rm -rf {} +
    echo "parts: the takes were removed too"
  fi
  echo "parts: removed"
}

case "$MODE" in
  check) check; exit $? ;;
  remove) remove; finish; exit 0 ;;
  link)
    DIR="$(cd "$LINK" && pwd)"
    PY="$DIR/venv/bin/python"; REPO="$DIR/anticipation"; W="$DIR/weights/music-medium-800k"
    [ -x "$PY" ] || fail "no python at $PY"
    [ -d "$REPO/anticipation" ] || fail "no anticipation clone at $REPO"
    [ -f "$W/config.json" ] || fail "no weights at $W"
    write_engine "$PY" "$REPO" "$W"
    ;;
  install)
    echo "parts: installing under $PARTS ($(free_gb) GB free before)"
    mkdir -p "$PARTS"
    if [ ! -x "$PARTS/venv/bin/python" ]; then
      BREW_PY="$(find_python || true)"
      if [ -z "$BREW_PY" ] && [ "$JSON" = 1 ] && command -v brew >/dev/null; then
        step "Installing Python 3.13 with Homebrew" 0.02
        brew install python@3.13
        BREW_PY="$(find_python || true)"
      fi
      [ -n "$BREW_PY" ] || fail "no Python 3.11 to 3.13 from Homebrew was found — brew install python@3.13 (or set BRIDGE_PARTS_PYTHON)"
      step "Making the Python environment" 0.05
      "$BREW_PY" -m venv "$PARTS/venv"
    fi
    step "Installing torch and the model's packages" 0.1
    "$PARTS/venv/bin/python" -m pip install -q -U pip wheel
    /usr/sbin/taskpolicy -c utility "$PARTS/venv/bin/python" -m pip install -q torch "transformers==4.57.6" tqdm numpy huggingface_hub mido
    step "Downloading the model's code" 0.42
    [ -d "$PARTS/anticipation/.git" ] || git clone -q "$REPO_URL" "$PARTS/anticipation"
    step "Downloading the note model" 0.45
    [ -f "$PARTS/weights/music-medium-800k/config.json" ] && [ -n "$(find "$PARTS/weights/music-medium-800k" -name '*.safetensors' -o -name '*.bin' | head -1)" ] || download_weights
    write_engine "$PARTS/venv/bin/python" "$PARTS/anticipation" "$PARTS/weights/music-medium-800k"
    ;;
esac
step "Trying it once" 0.9
selftest || fail "the note model was installed but its first take failed (see the log)"
check || fail "the note model was installed but its check failed (see the log)"
finish
echo "parts: done. The bridge finds it on the next request (no restart)."
