#!/bin/bash
# Archive Roundhouse (TestFlight app, scheme RoundhouseChatProd, Release, bundle id = STORE_BUNDLE_ID in App/project.yml) and upload it to App Store
# Connect / TestFlight (internal group "Me" only: the user's builds while he is away from his home Wi-Fi).
# Usage: tools/testflight.sh <build-number>          (a build number can be used once per version; it must be higher than the last upload's)
#        tools/testflight.sh --store <build-number>  the App Store build: no built-in bridge address (tools/secrets.sh --store), so a
#                                                    fresh install opens on first-run setup (Connect to your Mac, Try the demo), and
#                                                    check-release.sh --store refuses a binary carrying a private host or address.
#                                                    The owner's own Secrets.swift is put back afterwards.
#
# Signing: automatic, in the cloud. The archive and the export both run with -allowProvisioningUpdates and the App Store Connect API key,
# and the export (tools/ExportOptions.plist: method app-store-connect, destination upload, signingStyle automatic) lets Xcode make the
# distribution certificate and App Store profile itself. No local "Apple Distribution" certificate or "<id> AppStore" profile is needed.
#   API key: ~/.appstoreconnect/upload.env sets ASC_KEY_ID and ASC_ISSUER_ID; the key is ~/.appstoreconnect/private_keys/AuthKey_$ASC_KEY_ID.p8
#   Team id: $ROUNDHOUSE_TEAM_ID, or DEVELOPMENT_TEAM in App/Signing.local.xcconfig (gitignored; written from ROUNDHOUSE_TEAM_ID when missing).
#
# Build number: passed to xcodebuild as CURRENT_PROJECT_VERSION=<build-number>. The script never edits a tracked file, never commits and never
# pushes; App/project.yml's CURRENT_PROJECT_VERSION is only the default for local builds.
# Runs tools/check-release.sh first (it also fails on App Intent text with "mac", which Apple rejects: error 90626), and again on the archive.
# Never pipe xcodebuild through head.
set -eo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
STORE=""
if [ "${1:-}" = "--store" ]; then STORE="--store"; shift; fi
BUILD="${1:-}"
[[ "$BUILD" =~ ^[0-9]+$ ]] || { echo "usage: tools/testflight.sh [--store] <build-number>" >&2; exit 2; }
[ -f "$HOME/.appstoreconnect/upload.env" ] || { echo "no ~/.appstoreconnect/upload.env (ASC_KEY_ID, ASC_ISSUER_ID): cloud signing needs the App Store Connect API key" >&2; exit 1; }
. "$HOME/.appstoreconnect/upload.env"
KEY="$HOME/.appstoreconnect/private_keys/AuthKey_$ASC_KEY_ID.p8"
[ -n "${ASC_ISSUER_ID:-}" ] && [ -f "$KEY" ] || { echo "upload.env needs ASC_KEY_ID and ASC_ISSUER_ID, and the key at $KEY" >&2; exit 1; }
AUTH=(-allowProvisioningUpdates -authenticationKeyPath "$KEY" -authenticationKeyID "$ASC_KEY_ID" -authenticationKeyIssuerID "$ASC_ISSUER_ID")
# The upload is the committed source (plus the gitignored Secrets.swift and Signing.local.xcconfig).
if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  echo "refusing: working tree has uncommitted changes to tracked files; commit or revert them first" >&2; git status --short --untracked-files=no >&2; exit 1
fi
# The bridge address (gitignored). TestFlight (the owner's builds): this Mac's Tailscale address, as tools/build-ipad.sh
# writes it. Store: none; the owner's file waits in App/build and comes back when this script ends, however it ends.
if [ -n "$STORE" ]; then
  mkdir -p App/build
  rm -f App/build/Secrets.swift.owner
  [ -f App/Sources/Secrets.swift ] && mv App/Sources/Secrets.swift App/build/Secrets.swift.owner
  # put the owner's file back (or none, as before): a later TestFlight or direct build must not get the store's nil
  trap 'if [ -f "$ROOT/App/build/Secrets.swift.owner" ]; then mv -f "$ROOT/App/build/Secrets.swift.owner" "$ROOT/App/Sources/Secrets.swift"; else rm -f "$ROOT/App/Sources/Secrets.swift"; fi' EXIT
  tools/secrets.sh --store
else
  tools/secrets.sh --dev
fi
STORE_ID="$(sed -nE 's/^ *STORE_BUNDLE_ID: *"?([^" #]+).*/\1/p' App/project.yml | head -1)"
[ -n "$STORE_ID" ] || { echo "no STORE_BUNDLE_ID in App/project.yml" >&2; exit 1; }
tools/check-release.sh $STORE
cd App
if [ -n "${ROUNDHOUSE_TEAM_ID:-}" ] && [ ! -f Signing.local.xcconfig ]; then printf "DEVELOPMENT_TEAM = %s\n" "$ROUNDHOUSE_TEAM_ID" > Signing.local.xcconfig; fi
TEAM_ID="${ROUNDHOUSE_TEAM_ID:-}"
[ -n "$TEAM_ID" ] || TEAM_ID=$(sed -n "s/^DEVELOPMENT_TEAM *= *//p" Signing.local.xcconfig 2>/dev/null | tr -d " ")
[ -n "$TEAM_ID" ] || { echo "No Apple team id: set ROUNDHOUSE_TEAM_ID, or copy App/Signing.local.xcconfig.example to App/Signing.local.xcconfig" >&2; exit 1; }
xcodegen generate
ARCHIVE=build/Roundhouse.xcarchive
rm -rf "$ARCHIVE"
xcodebuild -project RoundhouseChat.xcodeproj -scheme RoundhouseChatProd -configuration Release -destination 'generic/platform=iOS' \
  -archivePath "$ARCHIVE" "${AUTH[@]}" CODE_SIGN_STYLE=Automatic DEVELOPMENT_TEAM="$TEAM_ID" CURRENT_PROJECT_VERSION="$BUILD" archive
# the archived (signed) .app itself, before anything is exported or uploaded
APP="$ARCHIVE/Products/Applications/RoundhouseChatProd.app"
../tools/check-release.sh $STORE --app "$APP"
../tools/check-groups.sh "$APP"
GOT="$(/usr/libexec/PlistBuddy -c "Print :CFBundleVersion" "$APP/Info.plist")"
[ "$GOT" = "$BUILD" ] || { echo "the archive's build number is \"$GOT\", not $BUILD" >&2; exit 1; }
EXPORT_OPTS=build/ExportOptions.plist
cp ../tools/ExportOptions.plist "$EXPORT_OPTS"
/usr/libexec/PlistBuddy -c "Set :teamID $TEAM_ID" "$EXPORT_OPTS"
rm -rf build/export
xcodebuild -exportArchive -archivePath "$ARCHIVE" -exportOptionsPlist "$EXPORT_OPTS" -exportPath build/export "${AUTH[@]}"
echo "uploaded RoundhouseChatProd ($STORE_ID) build $BUILD${STORE:+ (store: no built-in bridge)} (nothing committed: App/project.yml is unchanged)"
