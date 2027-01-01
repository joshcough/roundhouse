#!/bin/bash
# Build, install and launch Roundhouse (com.joshcough.nightroll.chat.dev) on a device. Dev-only: never the App Store.
#   tools/build-ipad.sh            the iPhone ($ROUNDHOUSE_IPHONE_ID)
#   tools/build-ipad.sh ipad       the iPad ($ROUNDHOUSE_IPAD_ID)
#   DEVICE=<udid> tools/build-ipad.sh
#   tools/build-ipad.sh --build-only   build and sign for any iOS device; installs and launches nothing, needs no device id
# The widget needs an App Group that Apple must allow first (docs/app.md, "Allow the widget"). The script checks before the
# build (tools/widget-signing.mjs) and leaves the widget out when it could not be signed. ROUNDHOUSE_WIDGET=1 forces the
# widget in, ROUNDHOUSE_WIDGET=0 leaves it out.
# Device ids: `xcrun devicectl list devices`. Team id: ROUNDHOUSE_TEAM_ID or App/Signing.local.xcconfig.
# The built-in bridge address goes into App/Sources/Secrets.swift (gitignored; tools/secrets.sh --dev): ROUNDHOUSE_BRIDGE_URL,
# else this Mac's Tailscale name, else none: with no Tailscale the app learns the Mac's address on this network from the
# bridge once it is paired (to-do #1318), so it goes direct on the same Wi-Fi.
set -eo pipefail
. "$(dirname "$0")/install-ask.sh"
cd "$(dirname "$0")/../App"
BUNDLE_ID=com.joshcough.nightroll.chat.dev
IPHONE="${ROUNDHOUSE_IPHONE_ID:-}"
IPAD="${ROUNDHOUSE_IPAD_ID:-}"
WIDGET="${ROUNDHOUSE_WIDGET:-}"
case "$WIDGET" in ""|0|1) ;; *) echo "ROUNDHOUSE_WIDGET must be 1 (with the widget), 0 (without) or unset (check)" >&2; exit 1 ;; esac
BUILD_ONLY=""
DEV=$IPHONE
for a in "$@"; do case "$a" in --build-only) BUILD_ONLY=1 ;; ipad) DEV=$IPAD ;; esac; done
DEV="${DEVICE:-$DEV}"
[ -n "$BUILD_ONLY" ] || [ -n "$DEV" ] || { echo "No device id: set DEVICE, ROUNDHOUSE_IPHONE_ID or ROUNDHOUSE_IPAD_ID (xcrun devicectl list devices)" >&2; exit 1; }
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
# With or without the widget, decided before the long build (to-do #2112).
case "$WIDGET" in
  1) WHY="ROUNDHOUSE_WIDGET=1" ;;
  0) WHY="ROUNDHOUSE_WIDGET=0" ;;
  *) ANSWER=$(ASC_KEY_ID="${ASC_KEY_ID:-}" ASC_ISSUER_ID="${ASC_ISSUER_ID:-}" ASC_KEY_FILE="$HOME/.appstoreconnect/private_keys/AuthKey_${ASC_KEY_ID:-}.p8" \
       node ../tools/widget-signing.mjs "$BUNDLE_ID" "$BUNDLE_ID.widgets" "group.$BUNDLE_ID") || ANSWER="no the check itself failed"
     case "$ANSWER" in "yes "*) WIDGET=1 ;; *) WIDGET=0 ;; esac
     WHY="${ANSWER#* }" ;;
esac
if [ "$WIDGET" = 1 ]; then
  SPEC=project.yml
  echo "Widget included: $WHY."
else
  SPEC=project-nowidget.yml
  echo "Widget left out: $WHY. To add it, see \"Allow the widget\" in docs/app.md."
fi
../tools/bridgechat-sync.sh --ensure   # a branch's swift/ or board changes are vendored by main's CI only after the merge
trap '../tools/bridgechat-sync.sh --release' EXIT   # a test or build run leaves app/vendor as HEAD has it (to-do #1238)
xcodegen generate --spec "$SPEC"
# a no-change build keeps the old embedded profile: drop the bundle so every build re-signs
rm -rf build/Build/Products/Debug-iphoneos/RoundhouseChat.app
if [ -n "$BUILD_ONLY" ]; then DEST="generic/platform=iOS"; else DEST="id=$DEV"; fi
if ! xcodebuild -project RoundhouseChat.xcodeproj -scheme RoundhouseChat -configuration Debug \
  -destination "$DEST" -derivedDataPath build -allowProvisioningUpdates "${AUTH[@]}" build \
  | grep -E "error:|BUILD"; then
  if [ "$WIDGET" = 1 ]; then echo "If signing failed on App Groups: check that group.$BUNDLE_ID is ticked on both App IDs and assigned to each (App Groups, Configure; docs/app.md, \"Allow the widget\"), or build without the widget: ROUNDHOUSE_WIDGET=0" >&2; fi
  exit 1
fi
if [ -n "$BUILD_ONLY" ]; then echo "Built only, nothing installed: app/App/build/Build/Products/Debug-iphoneos/RoundhouseChat.app"; exit 0; fi
# Roundhouse is asked first (Settings, New versions; install-ask.sh): exit 75 = built, and waits for a tap there
install_ask "Roundhouse" "$DEV" build/Build/Products/Debug-iphoneos/RoundhouseChat.app || exit $?
xcrun devicectl device install app --device "$DEV" build/Build/Products/Debug-iphoneos/RoundhouseChat.app | grep -i "installed"
install_done "Roundhouse" "$DEV" build/Build/Products/Debug-iphoneos/RoundhouseChat.app
xcrun devicectl device process launch --terminate-existing --device "$DEV" "$BUNDLE_ID" | tail -1
