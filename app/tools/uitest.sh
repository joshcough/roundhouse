#!/bin/bash
# The UI tests (App/UITests) on a simulator, against BridgeChat's in-process StubBridge: never the real bridge, no audio (-uitest).
#   tools/uitest.sh                    every test in RoundhouseChatUITests
#   tools/uitest.sh <Class>[/<test>] ...   one or more classes or tests
#   BUILD_ARGS="K=V ..." tools/uitest.sh   extra xcodebuild arguments for the build (CI: no index store, compilation caching)
#   SIM=<udid> tools/uitest.sh         another simulator (default: a booted iPhone, else the first available one; tools/pick-sim.sh)
# Screenshots are XCTest attachments in the printed .xcresult.
# Signed ad hoc (to-do #544): an unsigned simulator app gets -34018 from the Keychain, so profiles and a seeded relay
# pairing (Seed.pairing) would last only in memory.
set -eo pipefail
cd "$(dirname "$0")/../App"
source ../tools/pick-sim.sh   # sets SIM and prints the simulator it chose
DD="${DERIVED:-build/uitest}"
ONLY=()   # one -only-testing per argument
for t in "$@"; do ONLY+=("-only-testing:RoundhouseChatUITests/$t"); done
[ ${#ONLY[@]} -gt 0 ] || ONLY=("-only-testing:RoundhouseChatUITests")
read -ra EXTRA <<<"${BUILD_ARGS:-}"
[ -f Sources/Secrets.swift ] || printf 'enum Secrets {\n    static let bridgeURL: String? = nil\n}\n' > Sources/Secrets.swift
../tools/bridgechat-sync.sh --ensure   # a branch's swift/ or board changes are vendored by main's CI only after the merge
trap '../tools/bridgechat-sync.sh --release' EXIT   # a test or build run leaves app/vendor as HEAD has it (to-do #1238)
xcodegen generate >/dev/null
# Volume 0 goes into its data before the boot (to-do #3278); not on CI, as in silent-sim.sh. In the background, beside the build.
{ if [ -n "${CI:-}" ]; then xcrun simctl boot "$SIM"; else ../../tools/sim-silent.sh boot "$SIM"; fi; } >/dev/null 2>&1 & booting=$!
# Exit status (code review of #2006: this used to be 0 whatever happened): non-zero when the build fails, a test fails,
# or no test ran (a misspelt class). The full logs stay in $DD.
mkdir -p "$DD"; LOGS="$(cd "$DD" && pwd)"
if ! nice -n 10 xcodebuild -project RoundhouseChat.xcodeproj -scheme RoundhouseChat -destination "id=$SIM" -derivedDataPath "$DD" \
  build-for-testing CODE_SIGN_IDENTITY=- CODE_SIGN_STYLE=Manual DEVELOPMENT_TEAM= ${EXTRA[@]+"${EXTRA[@]}"} >"$LOGS/build.log" 2>&1; then
  grep -E "error:" "$LOGS/build.log" | head -40 || true
  echo "TEST BUILD FAILED (log: $LOGS/build.log)"; exit 1
fi
echo "TEST BUILD SUCCEEDED"
wait "$booting" || true
xcrun simctl bootstatus "$SIM" -b >/dev/null 2>&1 || true
source ../tools/silent-sim.sh   # sets SILENT; volume 0 on the simulator before anything launches, or no run
status=0
nice -n 10 ${SILENT[@]+"${SILENT[@]}"} xcodebuild -project RoundhouseChat.xcodeproj -scheme RoundhouseChat -destination "id=$SIM" -derivedDataPath "$DD" \
  test-without-building "${ONLY[@]}" >"$LOGS/test.log" 2>&1 || status=$?
grep -E "error:|Test Case .*(passed|failed)|TEST EXECUTE|\.xcresult$" "$LOGS/test.log" || true
read -r passed failed < <(../tools/test-counts.sh "$LOGS/test.log")   # real result lines only (to-do #890)
# The simulator's accessibility server can go away under a test (kAXErrorServerNotFound, twice in two days on GitHub's
# runners): nothing of the app was tested then. When that is the ONLY error of the run, the tests it hit run once more.
again=$(../tools/ax-lost.sh "$LOGS/test.log" "$status")
if [ -n "$again" ]; then
  echo "the simulator's accessibility server went away; once more: $(tr '\n' ' ' <<<"$again")"
  ONLY=(); while read -r t; do ONLY+=("-only-testing:RoundhouseChatUITests/$t"); done <<<"$again"
  status=0; first=$passed
  nice -n 10 ${SILENT[@]+"${SILENT[@]}"} xcodebuild -project RoundhouseChat.xcodeproj -scheme RoundhouseChat -destination "id=$SIM" -derivedDataPath "$DD" \
    test-without-building "${ONLY[@]}" >"$LOGS/test-again.log" 2>&1 || status=$?
  grep -E "error:|Test Case .*(passed|failed)|TEST EXECUTE|\.xcresult$" "$LOGS/test-again.log" || true
  read -r passed failed < <(../tools/test-counts.sh "$LOGS/test-again.log")
  [ "$passed" -eq "${#ONLY[@]}" ] || status=1   # every one of them must have run and passed
  passed=$((first + passed))
fi
echo "UI tests: $passed passed, $failed failed (xcodebuild exit $status; log: $LOGS/test.log)"
[ "$status" -eq 0 ] && [ "$failed" -eq 0 ] && [ "$passed" -gt 0 ] || exit 1
