#!/bin/zsh
# bridge/addons/write-part/install.sh (also run as bridge/parts/install.sh) — the note-model engine for Write part (docs/parts.md; optional: without it the Claude
# writers still work). Run once by hand on the Mac; the
# bridge reads <state>/parts/engine.json {py, repo, weights} on its own (BRIDGE_PARTS_PY/BRIDGE_PARTS_SCRIPT override).
#
#   bridge/parts/install.sh --link DIR   point at an existing setup (DIR/venv, DIR/anticipation, DIR/weights/music-medium-800k):
#                                        no second 2.3 GB copy
#   bridge/parts/install.sh              build a venv + clone + weights under <state>/parts/ (needs ~3 GB and the network)
#   bridge/parts/install.sh --check      python / torch / transformers versions, MPS, weights + clone; exit 1 with the fix
#
# Every install ends with the selftest: a built-in two-part toy (nobody's song), one take, under taskpolicy -c utility.
set -eu
STATE="${BRIDGE_STATE_DIR:-$HOME/.roundhouse-bridge}"
PARTS="$STATE/parts"
ENGINE="$PARTS/engine.json"
HERE="$(cd "$(dirname "$0")" && pwd)"
SCRIPT="$HERE/note_model.py"
BREW_PY="${BRIDGE_PARTS_PYTHON:-/opt/homebrew/bin/python3.13}"
REPO_URL="https://github.com/jthickstun/anticipation.git"
WEIGHTS_ID="stanford-crfm/music-medium-800k"
free_gb() { df -g / | awk 'NR==2 {print $4}'; }
field() { /usr/bin/python3 -c "import json,sys; print(json.load(open(sys.argv[1]))[sys.argv[2]])" "$ENGINE" "$1"; }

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

case "${1:-}" in
  --check) check; exit $? ;;
  --link)
    DIR="${2:-}"; [ -n "$DIR" ] || { echo "usage: install.sh --link DIR"; exit 2; }
    DIR="$(cd "$DIR" && pwd)"
    PY="$DIR/venv/bin/python"; REPO="$DIR/anticipation"; W="$DIR/weights/music-medium-800k"
    [ -x "$PY" ] || { echo "parts: no python at $PY"; exit 1; }
    [ -d "$REPO/anticipation" ] || { echo "parts: no anticipation clone at $REPO"; exit 1; }
    [ -f "$W/config.json" ] || { echo "parts: no weights at $W"; exit 1; }
    write_engine "$PY" "$REPO" "$W"
    ;;
  "")
    echo "parts: installing under $PARTS ($(free_gb) GB free before)"
    [ -x "$BREW_PY" ] || { echo "parts: $BREW_PY not found — brew install python@3.13 (or set BRIDGE_PARTS_PYTHON)"; exit 1; }
    mkdir -p "$PARTS"
    [ -x "$PARTS/venv/bin/python" ] || "$BREW_PY" -m venv "$PARTS/venv"
    "$PARTS/venv/bin/python" -m pip install -q -U pip wheel
    /usr/sbin/taskpolicy -b "$PARTS/venv/bin/python" -m pip install -q torch "transformers==4.57.6" tqdm numpy huggingface_hub
    [ -d "$PARTS/anticipation/.git" ] || git clone -q "$REPO_URL" "$PARTS/anticipation"
    [ -f "$PARTS/weights/music-medium-800k/config.json" ] || \
      "$PARTS/venv/bin/python" -c "import sys; from huggingface_hub import snapshot_download; snapshot_download(sys.argv[1], local_dir=sys.argv[2])" "$WEIGHTS_ID" "$PARTS/weights/music-medium-800k"
    write_engine "$PARTS/venv/bin/python" "$PARTS/anticipation" "$PARTS/weights/music-medium-800k"
    ;;
  *) echo "usage: install.sh [--link DIR | --check]"; exit 2 ;;
esac
selftest
check
echo "parts: done. Restart the bridge so GET /v1/parts says installed: true."
