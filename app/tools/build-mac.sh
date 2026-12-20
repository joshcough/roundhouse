#!/bin/bash
# Build Roundhouse for this Mac as "Designed for iPad" and install it as ~/Applications/NR Chat Dev.app, then launch it (#1861).
# Apple Silicon only. On the Mac the app talks to the bridge on 127.0.0.1:8787 (MacRun.localBridge); Settings can change it.
#   tools/build-mac.sh                              build, install, launch (the bridge at 127.0.0.1:8787)
#   tools/build-mac.sh http://127.0.0.1:8797        launch against another bridge for this run only (a test bridge; not saved)
#   tools/build-mac.sh --release [url]              a Release build: no DEBUG hooks (the shot listener), for a Mac you do not own
# The wrapper (NR Chat Dev.app/Wrapper/RoundhouseChat.app + WrappedBundle link) is how macOS runs an iOS app outside Xcode.
set -eo pipefail
cd "$(dirname "$0")/../App"
CONFIG=Debug
if [ "${1:-}" = --release ]; then CONFIG=Release; shift; fi
[ "$(uname -m)" = arm64 ] || { echo "Designed for iPad needs Apple Silicon" >&2; exit 1; }
[ -f Sources/Secrets.swift ] || printf 'enum Secrets {\n    static let bridgeURL: String? = nil\n}\n' > Sources/Secrets.swift
AUTH=()
if [ -f "$HOME/.appstoreconnect/upload.env" ]; then
  source "$HOME/.appstoreconnect/upload.env"
  AUTH=(-authenticationKeyPath "$HOME/.appstoreconnect/private_keys/AuthKey_$ASC_KEY_ID.p8" -authenticationKeyID "$ASC_KEY_ID" -authenticationKeyIssuerID "$ASC_ISSUER_ID")
fi
../tools/bridgechat-sync.sh --ensure   # a branch's swift/ or board changes are vendored by main's CI only after the merge
trap '../tools/bridgechat-sync.sh --release' EXIT   # a test or build run leaves app/vendor as HEAD has it (to-do #1238)
xcodegen generate --spec project-mac.yml   # no widget extension, no App Group on the Mac (project-mac.yml)
# a no-change build keeps the old bundle (and its old signing): drop it so every build re-signs, as build-ipad.sh does
rm -rf "build/Build/Products/$CONFIG-iphoneos/RoundhouseChat.app"
# The Mac is a registered device in the team (first build registered it); the profile then covers it.
xcodebuild -project RoundhouseChat.xcodeproj -scheme RoundhouseChat -configuration "$CONFIG" \
  -destination "platform=macOS,arch=arm64,variant=Designed for iPad" -derivedDataPath build \
  -allowProvisioningUpdates -allowProvisioningDeviceRegistration "${AUTH[@]}" build | grep -E "error:|BUILD"
APP="$HOME/Applications/NR Chat Dev.app"
pkill -x RoundhouseChat || true
rm -rf "$APP/Wrapper/RoundhouseChat.app"
mkdir -p "$APP/Wrapper"
ditto "build/Build/Products/$CONFIG-iphoneos/RoundhouseChat.app" "$APP/Wrapper/RoundhouseChat.app"
# always relink: an older install's link (a wrapper under its old app name) would keep launching the old bundle
ln -sfn Wrapper/RoundhouseChat.app "$APP/WrappedBundle"
# without this a replaced bundle can fail to launch ("Launchd job spawn failed", 162)
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$APP"
# The Dock and Finder cache the icon by bundle date: touch the wrapper so a new AppIcon shows (#1975).
touch "$APP" "$APP/Wrapper" "$APP/Wrapper/RoundhouseChat.app"
killall Dock 2>/dev/null || true
# A URL argument is the launch's -bridgeURL (UserDefaults' argument domain: read first, never saved, so Settings keep theirs).
if [ -n "$1" ]; then open -n "$APP" --args -bridgeURL "$1"; else open "$APP"; fi
echo "installed ($CONFIG): $APP"
