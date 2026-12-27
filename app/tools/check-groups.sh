#!/bin/bash
# The keychain groups of a SIGNED .app: its own first (an item that names no group goes there, as before), then the place the
# team's apps on one device share, and the same name in Info.plist. A build without them keeps its Macs to itself and nothing
# else notices: check-release.sh builds unsigned.
#   tools/check-groups.sh <path to .app>      tools/testflight.sh runs it on the archive, before anything is uploaded
set -euo pipefail
APP="${1:?usage: tools/check-groups.sh <path to .app>}"
fail() { echo "FAIL: $*" >&2; exit 1; }
[ -d "$APP" ] || fail "no app at $APP"
ENT="$(mktemp -t check-groups)"; trap 'rm -f "$ENT"' EXIT
codesign -d --entitlements - --xml "$APP" > "$ENT" 2>/dev/null && [ -s "$ENT" ] || fail "$APP is not signed, or has no entitlements"
get() { /usr/libexec/PlistBuddy -c "Print :$2" "$1" 2>/dev/null || true; }
ID="$(get "$APP/Info.plist" CFBundleIdentifier)"; TEAM="$(get "$ENT" com.apple.developer.team-identifier)"
OWN="$(get "$ENT" keychain-access-groups:0)"; SHARED="$(get "$ENT" keychain-access-groups:1)"; NAMED="$(get "$APP/Info.plist" AccountsGroup)"
[ -n "$TEAM" ] || fail "the signature names no team"
[ "$OWN" = "$TEAM.$ID" ] || fail "the first keychain group is not the app's own"
[ "$SHARED" = "$TEAM.shared.accounts" ] || fail "the second keychain group is not the shared one"
[ "$NAMED" = "$SHARED" ] || fail "Info.plist AccountsGroup is not the shared group"
echo "check-groups: OK"
