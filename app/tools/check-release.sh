#!/bin/bash
# Audits the TestFlight app (RoundhouseChatProd, Release): builds it for generic iOS, unsigned, and checks the bundle's identity and
# the Info.plist keys an upload needs. Roundhouse goes to the internal TestFlight group only (the user's own builds), so the Mac bridge
# address is EXPECTED in it; the store apps' game-name/audio scan and dev-wiring checks do not apply (no music, no game code).
#   tools/check-release.sh              build, then check
#   tools/check-release.sh --app <path> check an existing .app (no build)
# Also checks vendor/BridgeChat and vendor/Board against their pinned commit (tools/bridgechat-sync.sh --check).
# Never installs or launches anything.
#   tools/check-release.sh --intents <dir>  only the App Intent wording check below, on the .swift files under <dir>
# App Intent wording: Apple rejects an upload (error 90626, "Invalid Siri Support") when an intent's title or description, a
# parameter title or dialog, an AppEnum display name or an AppShortcut phrase or short title contains "mac" (any case, even
# inside a word). Interpolations such as \(.applicationName) are left out of the scan.
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
check_intents() {
  find "$1" -name '*.swift' -not -path '*/build/*' -print0 | xargs -0 perl -0ne '
    my $f = $ARGV; my $s = $_; my @hits;
    next unless $s =~ /\b(?:AppIntent|AppShortcutsProvider|AppEnum|AppEntity)\b/;
    my $lit = qr/"((?:[^"\\]|\\.)*)"/;
    my @regions;
    push @regions, $1 while $s =~ /(?:IntentDescription\s*\(|LocalizedStringResource\s*=|TypeDisplayRepresentation\s*=|\b(?:title|shortTitle|description|requestValueDialog)\s*:)\s*($lit)/g;
    push @regions, $1 while $s =~ /\b(?:phrases\s*:|caseDisplayRepresentations\s*:[^=]*=)\s*(\[.*?\])/gs;
    for my $r (@regions) {
      while ($r =~ /$lit/g) { my $t = $1; (my $plain = $t) =~ s/\\\([^)]*\)//g; push @hits, $t if $plain =~ /mac/i; }
    }
    print "FAIL: $f: App Intent text contains \"mac\" (Apple rejects the upload, error 90626): \"$_\"\n" for @hits;
    $bad = 1 if @hits;
    END { exit($bad ? 1 : 0) }' || return 1   # GNU xargs exits 123 when perl fails: say 1
}
if [ "${1:-}" = "--intents" ]; then
  [ -d "${2:-}" ] || { echo "usage: tools/check-release.sh --intents <dir>" >&2; exit 2; }
  check_intents "$2" && echo "check-release: intent wording OK"; exit $?
fi
check_intents "$ROOT/App" || exit 1
APPDIR=""
[ "${1:-}" = "--app" ] && APPDIR="$(cd "$(dirname "${2:-.}")" && pwd)/$(basename "${2:-.}")"
# The vendored BridgeChat and board come from one commit, unedited (native shell step 2, D4).
"$ROOT/tools/bridgechat-sync.sh" --check || { echo "FAIL: vendor/BridgeChat or vendor/Board does not match its VERSION (CLAUDE_BRIDGE=<Roundhouse checkout>)"; exit 1; }
cd "$ROOT/App"
STORE_ID="$(sed -nE 's/^ *STORE_BUNDLE_ID: *"?([^" #]+).*/\1/p' project.yml | head -1)"
[ -n "$STORE_ID" ] || { echo "FAIL: no STORE_BUNDLE_ID in App/project.yml"; exit 1; }
[ -f Sources/Secrets.swift ] || { echo "FAIL: no App/Sources/Secrets.swift (tools/testflight.sh or tools/build-ipad.sh writes it)"; exit 1; }
if [ -z "$APPDIR" ]; then
  xcodegen generate >/dev/null || { echo "FAIL: xcodegen failed" >&2; exit 1; }
  LOG="build/check-release.log"; mkdir -p build
  echo "== xcodebuild Release (generic iOS, unsigned)"
  ${NR_TEST_BG-taskpolicy -c utility} xcodebuild -project RoundhouseChat.xcodeproj -scheme RoundhouseChatProd -configuration Release \
    -destination 'generic/platform=iOS' -derivedDataPath build/release CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO \
    build >"$LOG" 2>&1 || { grep -E "error:" "$LOG" | head -20; echo "FAIL: Release build (log: App/$LOG)"; exit 1; }
  APPDIR="build/release/Build/Products/Release-iphoneos/RoundhouseChatProd.app"
fi
[ -d "$APPDIR" ] || { echo "FAIL: no app at $APPDIR"; exit 1; }
fail=0
bad() { echo "FAIL: $*"; fail=1; }
[ -f "$APPDIR/RoundhouseChatProd" ] || bad "no binary at $APPDIR/RoundhouseChatProd"
PL="$APPDIR/Info.plist"
pb() { /usr/libexec/PlistBuddy -c "Print :$1" "$PL" 2>/dev/null; }
[ "$(pb CFBundleIdentifier)" = "$STORE_ID" ] || bad "bundle id is \"$(pb CFBundleIdentifier)\", not STORE_BUNDLE_ID $STORE_ID"
[ "$(pb CFBundleDisplayName)" = "Roundhouse" ] || bad "display name is \"$(pb CFBundleDisplayName)\""
[ "$(pb ITSAppUsesNonExemptEncryption)" = "false" ] || bad "ITSAppUsesNonExemptEncryption is not NO"
[[ "$(pb CFBundleShortVersionString)" =~ ^[0-9]+(\.[0-9]+)*$ ]] || bad "version is \"$(pb CFBundleShortVersionString)\""
[[ "$(pb CFBundleVersion)" =~ ^[0-9]+$ ]] || bad "build number is \"$(pb CFBundleVersion)\""
[ -n "$(pb CFBundleIcons:CFBundlePrimaryIcon:CFBundleIconName)" ] || bad "no app icon"
# The privacy manifest (App/Sources/PrivacyInfo.xcprivacy): without it App Store Connect warns ITMS-91053 on every upload.
[ -f "$APPDIR/PrivacyInfo.xcprivacy" ] || bad "no PrivacyInfo.xcprivacy in the bundle"
for k in NSMicrophoneUsageDescription NSSpeechRecognitionUsageDescription NSLocalNetworkUsageDescription NSCameraUsageDescription; do
  pb "$k" >/dev/null || bad "Info.plist has no $k"
done
# BridgeChat is a static library: no separate framework or bundle for it.
if find "$APPDIR" -iname '*BridgeChat*.framework' | grep -q .; then bad "BridgeChat is in the bundle as its own framework"; fi
[ $fail -eq 0 ] && { echo "check-release: OK ($APPDIR)"; exit 0; }
exit 1
