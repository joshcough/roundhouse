#!/bin/bash
# Build, install and launch Roundhouse (com.joshcough.nightroll.chat.dev) on a device. Dev-only: never the App Store.
#   tools/build-ipad.sh            the iPhone ($ROUNDHOUSE_IPHONE_ID)
#   tools/build-ipad.sh ipad       the iPad ($ROUNDHOUSE_IPAD_ID)
#   DEVICE=<udid> tools/build-ipad.sh
# Device ids: `xcrun devicectl list devices`. Team id: ROUNDHOUSE_TEAM_ID or App/Signing.local.xcconfig.
# The built-in bridge address goes into App/Sources/Secrets.swift (gitignored; tools/secrets.sh --dev): ROUNDHOUSE_BRIDGE_URL,
# else this Mac's Tailscale name, else none: with no Tailscale the app learns the Mac's address on this network from the
# bridge once it is paired (to-do #1318), so it goes direct on the same Wi-Fi.
set -eo pipefail
cd "$(dirname "$0")/../App"
BUNDLE_ID=com.joshcough.nightroll.chat.dev
IPHONE="${ROUNDHOUSE_IPHONE_ID:-}"
IPAD="${ROUNDHOUSE_IPAD_ID:-}"
case "${1:-iphone}" in ipad) DEV=$IPAD ;; *) DEV=$IPHONE ;; esac
DEV="${DEVICE:-$DEV}"
[ -n "$DEV" ] || { echo "No device id: set DEVICE, ROUNDHOUSE_IPHONE_ID or ROUNDHOUSE_IPAD_ID (xcrun devicectl list devices)" >&2; exit 1; }
# Your Apple team id: App/Signing.local.xcconfig (gitignored), written here from ROUNDHOUSE_TEAM_ID when it is missing.
if [ -n "${ROUNDHOUSE_TEAM_ID:-}" ] && [ ! -f Signing.local.xcconfig ]; then printf "DEVELOPMENT_TEAM = %s\n" "$ROUNDHOUSE_TEAM_ID" > Signing.local.xcconfig; fi
[ -f Signing.local.xcconfig ] || { echo "No Apple team id: set ROUNDHOUSE_TEAM_ID, or copy App/Signing.local.xcconfig.example to App/Signing.local.xcconfig" >&2; exit 1; }
TEAM_ID=$(sed -n "s/^DEVELOPMENT_TEAM *= *//p" Signing.local.xcconfig | tr -d " ")
../tools/secrets.sh --dev   # only when missing: ROUNDHOUSE_BRIDGE_URL, else Tailscale, else none (the app learns it once paired)
# Push needs an explicit App ID + profile; the wildcard profile drops aps-environment. With the App Store Connect key
# (as testflight.sh) Xcode's automatic signing makes and refreshes them.
AUTH=()
if [ -f "$HOME/.appstoreconnect/upload.env" ]; then
  source "$HOME/.appstoreconnect/upload.env"
  AUTH=(-authenticationKeyPath "$HOME/.appstoreconnect/private_keys/AuthKey_$ASC_KEY_ID.p8" -authenticationKeyID "$ASC_KEY_ID" -authenticationKeyIssuerID "$ASC_ISSUER_ID")
fi
../tools/bridgechat-sync.sh --ensure   # a branch's swift/ or board changes are vendored by main's CI only after the merge
trap '../tools/bridgechat-sync.sh --release' EXIT   # a test or build run leaves app/vendor as HEAD has it (to-do #1238)
xcodegen generate
# a no-change build keeps the old embedded profile: drop the bundle so every build re-signs
rm -rf build/Build/Products/Debug-iphoneos/RoundhouseChat.app
xcodebuild -project RoundhouseChat.xcodeproj -scheme RoundhouseChat -configuration Debug \
  -destination "id=$DEV" -derivedDataPath build -allowProvisioningUpdates "${AUTH[@]}" build \
  | grep -E "error:|BUILD"
xcrun devicectl device install app --device "$DEV" build/Build/Products/Debug-iphoneos/RoundhouseChat.app | grep -i "installed"
xcrun devicectl device process launch --terminate-existing --device "$DEV" "$BUNDLE_ID" | tail -1
