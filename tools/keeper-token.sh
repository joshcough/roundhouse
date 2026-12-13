#!/bin/sh
# tools/keeper-token.sh — store a long-lived Claude login token for unattended weeks (#1855). The user runs it himself:
#   1. claude setup-token            (prints a token; copy it)
#   2. sh tools/keeper-token.sh      (paste it at the hidden prompt; it goes into the login keychain only)
# The keeper's restarted session and the bridge's Claude jobs then run with CLAUDE_CODE_OAUTH_TOKEN from that item.
# Never on a command line, never in a file or a log. Remove: sh tools/keeper-token.sh --remove
SERVICE=roundhouse-claude-oauth
OLD_SERVICE=nightroll-claude-oauth   # its name before the rename: still read (and removed with --remove); storing again moves it
if [ "$1" = "--remove" ]; then
  r=1
  security delete-generic-password -s "$SERVICE" -a "$USER" >/dev/null 2>&1 && r=0
  security delete-generic-password -s "$OLD_SERVICE" -a "$USER" >/dev/null 2>&1 && r=0
  [ $r = 0 ] && echo "keeper token: removed" || echo "keeper token: none stored"
  exit 0
fi
if [ "$1" = "--check" ]; then
  if security find-generic-password -s "$SERVICE" >/dev/null 2>&1; then echo "keeper token: stored"
  elif security find-generic-password -s "$OLD_SERVICE" >/dev/null 2>&1; then echo "keeper token: stored under the old name $OLD_SERVICE (it is used; run this script again to store it as $SERVICE)"
  else echo "keeper token: none stored"; fi
  exit 0
fi
echo "Paste the token from 'claude setup-token' at the password prompt (twice; nothing is shown)."
# -w as the LAST argument with no value: security prompts for it, so it never lands in shell history or ps. -U replaces an old one.
security add-generic-password -U -s "$SERVICE" -a "$USER" -l "Roundhouse Claude login (keeper)" -w
security delete-generic-password -s "$OLD_SERVICE" -a "$USER" >/dev/null 2>&1 && echo "keeper token: the old item $OLD_SERVICE was removed (it held the previous token)"
echo "keeper token: stored in the login keychain as $SERVICE"
