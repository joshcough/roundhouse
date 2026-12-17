#!/bin/sh
# Roundhouse on Android (docs/android.md): the built board (bridge/board/, made on main by CI) plus android/web/shell.js
# into www/, then into the Android project, then a build.
#   android/tools/build.sh                 debug APK  -> native/app/build/outputs/apk/debug/app-debug.apk
#   android/tools/build.sh --release       Play bundle -> native/app/build/outputs/bundle/release/app-release.aab
#   android/tools/build.sh --board         first rebuild the board from board/ (to try a branch's board change)
#   android/tools/build.sh --web-only      www/ and the sync only, no Gradle
# Needs JDK 21 (JAVA_HOME, else Homebrew's openjdk@21) and the Android SDK, platform 36 (ANDROID_HOME, else
# ~/Library/Android/sdk). No Android Studio.
set -eu
HERE=$(cd "$(dirname "$0")/.." && pwd)
ROOT=$(cd "$HERE/.." && pwd)
release=0 board=0 webonly=0
for a in "$@"; do
  case "$a" in
    --release) release=1 ;;
    --board) board=1 ;;
    --web-only) webonly=1 ;;
    *) echo "build.sh: unknown argument $a" >&2; exit 2 ;;
  esac
done

if [ "$board" = 1 ]; then (cd "$ROOT/board" && npm run build); fi
[ -f "$ROOT/bridge/board/board.js" ] || { echo "build.sh: no built board in bridge/board (run with --board)" >&2; exit 1; }
[ -d "$HERE/node_modules/@capacitor/cli" ] || (cd "$HERE" && npm ci --no-audit --no-fund)

# www: the board as the bridge serves it, with the app's script added before board.js (it must run first)
mkdir -p "$HERE/www"
rsync -a --delete --exclude SOURCE "$ROOT/bridge/board/" "$HERE/www/"
cp "$HERE/web/shell.js" "$HERE/www/shell.js"
node "$HERE/tools/www.mjs" "$HERE/www/index.html"

(cd "$HERE" && ./node_modules/.bin/cap sync android)
[ "$webonly" = 1 ] && exit 0

if [ -z "${JAVA_HOME:-}" ]; then
  for j in /opt/homebrew/opt/openjdk@21 /usr/local/opt/openjdk@21; do [ -d "$j" ] && JAVA_HOME="$j" && break; done
fi
[ -n "${JAVA_HOME:-}" ] || { echo "build.sh: JDK 21 not found (set JAVA_HOME; brew install openjdk@21)" >&2; exit 1; }
export JAVA_HOME
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
cd "$HERE/native"
if [ "$release" = 1 ]; then
  ./gradlew --quiet bundleRelease assembleRelease
  ls -l app/build/outputs/bundle/release/app-release.aab
  [ -f keystore.properties ] || echo "build.sh: no keystore.properties: the bundle is unsigned (docs/android.md, \"Release\")"
else
  ./gradlew --quiet assembleDebug
  ls -l app/build/outputs/apk/debug/app-debug.apk
fi
