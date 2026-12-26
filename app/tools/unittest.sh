#!/bin/bash
# The unit tests (App/Tests) on a simulator, against BridgeChat's in-process StubBridge: never the real bridge.
#   tools/unittest.sh                  every test in RoundhouseChatTests
#   tools/unittest.sh <Class>[/<test>]   one class or test
#   SIM=<udid> tools/unittest.sh         another simulator (default: a booted iPhone, else the first available one; tools/pick-sim.sh)
#   BUILD_ARGS="K=V ..." tools/unittest.sh   extra xcodebuild arguments for the build (CI: no index store, compilation caching)
#   NICE=0 tools/unittest.sh            xcodebuild's nice level (default 10, to keep a Mac someone works on responsive)
#   BUILD_DEST="generic/platform=iOS Simulator" tools/unittest.sh   build for that destination, not the simulator itself (CI: a
#                                     build for the booting simulator sat ~3 minutes before it began; with ARCHS=arm64 in BUILD_ARGS)
set -eo pipefail
cd "$(dirname "$0")/../App"
source ../tools/pick-sim.sh   # sets SIM and prints the simulator it chose
DD="${DERIVED:-build/unittest}"
ONLY="RoundhouseChatTests${1:+/$1}"
../tools/bridgechat-sync.sh --ensure   # a branch's swift/ or board changes are vendored by main's CI only after the merge
trap '../tools/bridgechat-sync.sh --release' EXIT   # a test or build run leaves app/vendor as HEAD has it (to-do #1238)
[ -f Sources/Secrets.swift ] || printf 'enum Secrets {\n    static let bridgeURL: String? = nil\n}\n' > Sources/Secrets.swift
xcodegen generate >/dev/null
# The simulator boots while the app builds (to-do #363: a cold boot took 3 minutes on a CI runner, before the build began).
# Volume 0 goes into its data before the boot (to-do #3278); not on CI, as in silent-sim.sh.
{ [ -n "${CI:-}" ] || ../../tools/sim-silent.sh boot "$SIM" || true; xcrun simctl bootstatus "$SIM" -b; } >/dev/null 2>&1 & booting=$!
# Exit status (code review of #2006: this used to be 0 whatever happened): non-zero when the build fails, a test fails,
# or no test ran (a misspelt class). The full logs stay in $DD.
mkdir -p "$DD"; LOGS="$(cd "$DD" && pwd)"
read -ra EXTRA <<<"${BUILD_ARGS:-}"
started=$SECONDS
if ! nice -n "${NICE:-10}" xcodebuild -project RoundhouseChat.xcodeproj -scheme RoundhouseChat -destination "${BUILD_DEST:-id=$SIM}" -derivedDataPath "$DD" \
  build-for-testing CODE_SIGNING_ALLOWED=NO ${EXTRA[@]+"${EXTRA[@]}"} >"$LOGS/build.log" 2>&1; then
  grep -E "error:" "$LOGS/build.log" | head -40 || true
  echo "TEST BUILD FAILED (log: $LOGS/build.log)"; exit 1
fi
echo "TEST BUILD SUCCEEDED in $((SECONDS - started))s"
waited=$SECONDS; wait "$booting" || true   # bootstatus -b boots it and returns once it is ready; on failure xcodebuild boots it itself
echo "simulator ready ($((SECONDS - waited))s after the build)"
source ../tools/silent-sim.sh   # sets SILENT; volume 0 on the simulator before anything launches, or no run
status=0
started=$SECONDS
nice -n "${NICE:-10}" ${SILENT[@]+"${SILENT[@]}"} xcodebuild -project RoundhouseChat.xcodeproj -scheme RoundhouseChat -destination "id=$SIM" -derivedDataPath "$DD" \
  test-without-building -only-testing:"$ONLY" >"$LOGS/test.log" 2>&1 || status=$?
grep -E "error:|Test Case .*(passed|failed)|TEST EXECUTE|\.xcresult$" "$LOGS/test.log" || true
read -r passed failed < <(../tools/test-counts.sh "$LOGS/test.log")   # real result lines only (to-do #890)
echo "unit tests: $passed passed, $failed failed in $((SECONDS - started))s (xcodebuild exit $status; log: $LOGS/test.log)"
[ "$status" -eq 0 ] && [ "$failed" -eq 0 ] && [ "$passed" -gt 0 ] || exit 1
