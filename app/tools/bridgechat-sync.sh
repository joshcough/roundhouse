#!/bin/bash
# Vendor this repo at a pinned ref: swift → vendor/BridgeChat and the built web board (bridge/board) → vendor/Board,
# both from the same commit with the same VERSION (native shell step 2, D4: the page's messages and the Swift relay that
# answers them always come from one commit).
#   tools/bridgechat-sync.sh --ref <sha|branch>   fetch, export both, write VERSION in both
#   tools/bridgechat-sync.sh --ref <sha|branch> --no-test   same, skipping the swift tests (emergencies only)
#   tools/bridgechat-sync.sh --ensure             re-vendor from HEAD (no fetch, no tests) only when the copy differs from this checkout's sources (unittest.sh, build-ipad.sh, CI's ios-app)
#   tools/bridgechat-sync.sh --release           put app/vendor back as HEAD has it, but only if an --ensure in this checkout re-vendored it (the
#                                                 scripts that --ensure run it on exit, so a test or build leaves no built file changed, to-do #1238)
#   tools/bridgechat-sync.sh --fresh              exit 0 when the copy equals this checkout's sources, 1 when not
#   tools/bridgechat-sync.sh --check              verify the vendored files hash to the VERSION line (content, so it survives a squash merge), and board.js carries Board/SOURCE
# Also vendors tests/fixtures and tests/contract to vendor/tests/ (the swift tests read them there: the fixtures and the
# served-rows contract, tests/contract/served.json).
# After a --ref sync it runs `swift test` in vendor/BridgeChat (nice -n 15, --jobs 2, 20 min limit) and exits non-zero
# if the tests fail: the vendored code only changes here, so this is the one gate for those tests (not per push, not CI).
# Both --ref and --check run vendor/BridgeChat/check-usage-keys.sh on App/project.yml: a Face ID, camera, microphone or
# speech API used with no usage string fails here instead of crashing the app (other apps run the same vendored script).
# Reads via git archive only; never touches the working tree.
set -euo pipefail
cd "$(dirname "$0")/.."
BRIDGE="${CLAUDE_BRIDGE:-..}"   # this repo (app/ sits inside it)
DEST=vendor/BridgeChat
BOARD=vendor/Board
FIX=vendor/tests/fixtures   # the vendored swift tests read ../../../tests/fixtures relative to vendor/BridgeChat/Tests/BridgeChatTests
ENSURED="$(git -C "$BRIDGE" rev-parse --absolute-git-dir 2>/dev/null || echo /nonexistent)/bridgechat-ensured"   # marker: --ensure re-vendored
CONTRACT=vendor/tests/contract   # and ../../../tests/contract/served.json (ServedContractTests)

export_ref() { # sha dir path-in-repo
  mkdir -p "$2"
  git -C "$BRIDGE" archive "$1" "$3" | tar -x -C "$2" --strip-components="$(awk -F/ '{print NF}' <<<"$3")"
}

# A hash of the four vendored folders' files (VERSION, .build, .swiftpm and .DS_Store left out). With no arguments it hashes
# the vendored folders; with four directories it hashes those instead (the sources, to compare).
content_hash() {
  local d1="${1:-$DEST}" d2="${2:-$BOARD}" d3="${3:-$FIX}" d4="${4:-$CONTRACT}" d f
  for d in "$d1" "$d2" "$d3" "$d4"; do
    ( cd "$d" && find . -type f ! -name VERSION ! -name .DS_Store ! -path './.build/*' ! -path './.swiftpm/*' | LC_ALL=C sort | while IFS= read -r f; do printf '%s  %s\n' "$(shasum -a 256 < "$f" | cut -d' ' -f1)" "$f"; done )
    echo "--"
  done | shasum -a 256 | cut -d' ' -f1
}

# Export swift/, bridge/board and the tests' inputs from commit $1 into vendor/, write VERSION, check the usage strings.
vendor_from() {
  local sha="$1"
  rm -rf "$DEST" "$BOARD" vendor/tests
  export_ref "$sha" "$DEST" swift
  export_ref "$sha" "$BOARD" bridge/board
  export_ref "$sha" "$FIX" tests/fixtures
  export_ref "$sha" "$CONTRACT" tests/contract
  # Line 1 is a hash of the vendored CONTENT, not a commit: a squash merge rewrites the commit, never the content.
  printf 'content %s\n%s\nfrom %s\n' "$(content_hash)" "$(date +%Y-%m-%d)" "$sha" > "$DEST/VERSION"
  cp "$DEST/VERSION" "$BOARD/VERSION"
  echo "vendored BridgeChat and Board from $sha ($(head -1 "$DEST/VERSION"))"
  # a privacy-gated API in the vendored or app Swift with no usage string in the app crashes it (msg #462, #538)
  "$DEST/check-usage-keys.sh" App/project.yml -- App/Sources
}

run_tests=1; args=()
for a in "$@"; do if [ "$a" = "--no-test" ]; then run_tests=0; else args+=("$a"); fi; done
set -- ${args[@]+"${args[@]}"}

run_swift_tests() {
  echo "running swift test in $DEST (nice -n 15, --jobs 2) ..."
  local rc=0 pid
  ( cd "$DEST" && exec nice -n 15 swift test --jobs 2 ) & pid=$!
  local waited=0 limit="${SWIFT_TEST_TIMEOUT:-1200}"
  while kill -0 "$pid" 2>/dev/null; do
    if [ "$waited" -ge "$limit" ]; then pkill -P "$pid" 2>/dev/null || true; kill "$pid" 2>/dev/null || true; echo "swift test timed out after ${limit}s" >&2; break; fi
    sleep 1; waited=$((waited + 1))
  done
  wait "$pid" || rc=$?
  if [ "$rc" -ne 0 ]; then
    echo "SYNC FAILED: swift test in $DEST failed (exit $rc). The vendored files are written but NOT verified; do not commit them. (Emergency only: --no-test.)" >&2
    exit 1
  fi
  echo "swift tests passed"
}

case "${1:-}" in
  --ref)
    [ -n "${2:-}" ] || { echo "usage: $0 --ref <sha|branch>" >&2; exit 2; }
    git -C "$BRIDGE" fetch --quiet origin
    ref="$2"
    git -C "$BRIDGE" rev-parse --verify --quiet "origin/$ref^{commit}" >/dev/null && ref="origin/$ref"
    sha=$(git -C "$BRIDGE" rev-parse --verify "$ref^{commit}")
    vendor_from "$sha"
    if [ "$run_tests" = 1 ]; then run_swift_tests; else echo "WARNING: --no-test: swift tests skipped" >&2; fi
    ;;
  --ensure)
    # A branch never commits app/vendor (main's CI job re-vendors after each merge; docs/setup.md "Generated files and the
    # changelog"), so a checkout whose swift/, bridge/board or tests changed has a vendored copy behind it. Before a build or
    # the unit tests, re-vendor from HEAD when it differs (no fetch, no swift tests); never commit the result on a branch.
    if [ -d "$BRIDGE/swift" ] && [ "content $(content_hash "$BRIDGE/swift" "$BRIDGE/bridge/board" "$BRIDGE/tests/fixtures" "$BRIDGE/tests/contract")" = "$(head -1 "$DEST/VERSION" 2>/dev/null)" ]; then
      echo "ok: the vendored copy equals this checkout's sources"
    else
      vendor_from "$(git -C "$BRIDGE" rev-parse --verify "HEAD^{commit}")"
      { mkdir -p "$(dirname "$ENSURED")" && : > "$ENSURED"; } 2>/dev/null || true   # --release undoes this, and only this
      echo "note: app/vendor re-vendored from HEAD for this build; do not commit it on a branch (main's CI does)"
    fi
    ;;
  --release)
    # Undo what --ensure wrote: the vendored files (and the VERSION lines it rewrites) back to HEAD's, new files removed.
    # Nothing to do when --ensure found the copy current (no marker), so a hand-made `--ref` sync is never thrown away.
    if [ -f "$ENSURED" ]; then
      git -C "$BRIDGE" checkout -q HEAD -- "$PWD/vendor"
      git -C "$BRIDGE" clean -fdq -- "$PWD/vendor"
      rm -f "$ENSURED"
      echo "app/vendor put back as HEAD has it (--ensure had re-vendored it for this run)"
    fi
    ;;
  --fresh)
    # exit 0 when the vendored copy equals this checkout's sources, else 1 (tools/built-files.mjs: is live's copy stale?)
    [ "content $(content_hash "$BRIDGE/swift" "$BRIDGE/bridge/board" "$BRIDGE/tests/fixtures" "$BRIDGE/tests/contract")" = "$(head -1 "$DEST/VERSION" 2>/dev/null)" ]
    ;;
  --check)
    want=$(head -1 "$DEST/VERSION")
    fail=0
    if [ ! -f "$BOARD/VERSION" ] || [ "$(head -1 "$BOARD/VERSION")" != "$want" ]; then
      echo "MISMATCH: vendor/Board/VERSION is not '$want' (vendor/BridgeChat's)" >&2; fail=1
    fi
    have="content $(content_hash)"
    if [ "$have" = "$want" ]; then
      echo "ok: vendor/BridgeChat, vendor/Board, vendor/tests/fixtures and vendor/tests/contract match their VERSION ($want)"
    else
      echo "MISMATCH: the vendored files hash to '$have' but VERSION says '$want'" >&2; fail=1
    fi
    # Informational: is the vendored copy the same as the sources in this checkout (swift/, bridge/board, tests/fixtures)?
    if [ -d "$BRIDGE/swift" ] && [ -d "$BRIDGE/bridge/board" ] && [ -d "$BRIDGE/tests/fixtures" ] && [ -d "$BRIDGE/tests/contract" ]; then
      if [ "content $(content_hash "$BRIDGE/swift" "$BRIDGE/bridge/board" "$BRIDGE/tests/fixtures" "$BRIDGE/tests/contract")" = "$want" ]; then
        echo "ok: the vendored copy equals this checkout's sources"
      else
        echo "note: swift/, bridge/board, tests/fixtures or tests/contract changed since the last sync (run --ref to catch up)"
      fi
    fi
    stamp=$(head -1 "$BOARD/SOURCE" 2>/dev/null || true)
    if [[ "$stamp" =~ ^[0-9a-f]{16}$ ]] && grep -q "nr-board-build:$stamp" "$BOARD/board.js"; then
      echo "ok: vendor/Board/board.js carries its stamp $stamp"
    else
      echo "MISMATCH: vendor/Board/board.js does not carry nr-board-build:<vendor/Board/SOURCE>" >&2; fail=1
    fi
    # copies vendored before swift/check-usage-keys.sh existed lack it; every --ref sync since brings and runs it
    if [ -f "$DEST/check-usage-keys.sh" ]; then "$DEST/check-usage-keys.sh" App/project.yml -- App/Sources || fail=1; fi
    exit $fail
    ;;
  *) echo "usage: $0 --ref <sha|branch> [--no-test] | --ensure | --fresh | --check" >&2; exit 2 ;;
esac
