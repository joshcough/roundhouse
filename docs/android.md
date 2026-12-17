# The Android app (phone and tablet)

The board and its chat on Android, paired with your Mac's bridge: the same board as the browser and the iPhone app,
in a thin Capacitor shell, like the iPhone app is the board in a native shell. Features go in the board (`board/`); the
Android side only adds what a web page cannot do. It lives in `android/`.

| | iPhone / iPad app | Android app |
|---|---|---|
| The board and chat | the bundled board, every call through BridgeChat | the bundled board, every call through `board/src/Bridge/Link.js` |
| Reaching the Mac | relay, address, or both (Automatic) | relay, or a direct address |
| Pairing | scan the QR code, type its code at the Mac | scan the QR code (or paste its text), type its code at the Mac |
| Notifications | Apple push, sent by the bridge | Claude's notes, heard through the relay while the app runs |
| Allow / Deny | yes, behind Face ID | no: it reads and chats, never approves |
| Dictation, attach menu | yes | not yet (the board's own picture button works) |

## How it works

- **The page.** The app loads the board as the bridge serves it (`bridge/board/`, built on main) plus one script,
  `android/web/shell.js`, which runs before the board and sets `globalThis.nrStandalone`. With it set, the board's
  `Bridge/Link.js` knows the page has no bridge of its own: no "This Mac" profile, the first launch opens Settings,
  Connection, and a new pairing is the profile in use at once.
- **Pairing and the relay** are the browser board's (docs/phone-approvals.md, "A browser board on another bridge"):
  X25519 and HKDF for the channel, every message sealed with AES-256-GCM and signed with the device's P-256 key, byte
  for byte the iPhone app's wire (`tests/browser-link.test.mjs` holds `Link.js` to the same vectors as the bridge and
  the Swift). The keys are WebCrypto keys made non-extractable, kept in the app's IndexedDB. The app pairs as a device
  of kind `browser`: it keeps no approve key, the bridge sends it no prompts and counts no approve signature from it.
  The Mac's dialog says "The Android app named ...", and its chat messages show "Android" by their time.
- **The camera.** **Add profile** then **Scan and pair** (with the pairing text left empty) opens the camera
  (`ScannerPlugin`, zxing-android-embedded, no beep) to read the QR code on the Mac's board. Pasting the text under the
  code (its **Copy**) works too. Either way the app then shows an 8-character code to type in the Mac's dialog.
- **Notifications.** Android has no twin of Apple's push without a Google (Firebase) project, so the page itself
  listens: while a profile is in use, `shell.js` reads the chat every 5 s (through the relay, answered from the app's
  copy until the bridge says it changed) and, while the app is in the background, shows each new note from Claude as a
  notification ("Claude", its first line, as on the iPhone; the canned acks stay quiet). A tap opens the Chat tab.
  Four things keep that going in the background (without them, no note came through in a test of 6 minutes away on
  the emulator): `ListenService`, a foreground service with one silent, minimum-priority notification
  ("Listening for Claude"), so Android does not freeze the app; the web view's renderer kept at the app's priority out
  of sight; the web view told its window is still visible while the service runs (`MainActivity.onStop`), since
  Chromium freezes a hidden page after about 5 minutes (no timer, no network answer); and the check driven by the
  `Listen` plugin's tick every 5 s. Whether the app is in front comes from Android (the App plugin), not the page.
  Android asks for the notification permission once, after the first pairing.
- **Back** closes the open sheet or Settings first, then sends the app to the background.
- **Plain http** is allowed for a profile by direct address on your network (`http://192.168.1.20:8788`): what crosses
  it is still sealed and signed end to end.

## Build it

Needs JDK 21 (`brew install openjdk@21`, or set `JAVA_HOME`) and the Android SDK with platform 36 (`ANDROID_HOME`,
else `~/Library/Android/sdk`). No Android Studio.

- `android/tools/build.sh`: copies the built board into `android/www/`, adds `shell.js` (`android/tools/www.mjs`),
  syncs the Capacitor project (`android/native/`) and builds the debug APK, "Roundhouse Dev"
  (`com.joshcough.roundhouse.dev`), at `android/native/app/build/outputs/apk/debug/app-debug.apk`.
- `--board` rebuilds the board from `board/` first (to try a branch's board change; restore the built files before
  committing, see CLAUDE.md). `--web-only` stops after the sync.
- Install on a phone or tablet with USB debugging on: `adb install -r <the APK>`.

## Release (Google Play)

`android/tools/build.sh --release` builds the Play bundle (`app-release.aab`, application id `com.joshcough.roundhouse`,
"Roundhouse") and a release APK. They are signed with the upload key named in `android/native/keystore.properties`
(never committed: `storeFile`, `storePassword`, `keyAlias`, `keyPassword`); without that file they build unsigned.
Before the first upload: make the upload key (`keytool -genkeypair -v -keystore upload.jks -alias upload -keyalg RSA
-keysize 2048 -validity 10000`), raise `versionCode` in `android/native/app/build.gradle` for every upload, and in the
Play Console declare the foreground service type (`remoteMessaging`: it carries the bridge's messages to this device)
and the camera (the pairing code only). A new personal Play account must run a closed test (12 testers, 14 days) before
it may publish.

## Try it on the emulator

The emulator must be silent: `android/tools/emu.sh start phone` (or `tablet`) makes its AVD with no sound device
(`hw.audioOutput=no`), boots it with `-no-audio -no-window -no-boot-anim`, one at a time, and `android/tools/emu.sh
stop` shuts it down. Never start an emulator another way on a Mac someone works at.

`node android/tools/dev-world.mjs --seed` starts a throwaway relay (the relay's real Worker code) and bridge, both on
free ports with temporary state, never the live bridges'. It makes the relay's port the emulator's own `127.0.0.1`
(`adb reverse`), and prints a pairing text and a code file. In the app: **Add profile**, paste the pairing text,
**Pair**; then write the 8-character code the app shows into the code file (it plays the Mac's dialog). To send the app
a note: `node tests/helpers/run-bridge.mjs --port <the bridge's port> --say "<text>" --app chat`. Screenshots:
`adb exec-out screencap -p > shot.png`.

## Tests

`tests/android-shell.test.mjs` (in the suite): the app's shell in `Link.js` with no profile, the scan, a pairing
through the relay's real Worker code with the code typed at the Mac, the profile used at once, its calls through the
relay, and `www.mjs` and `shell.js` themselves.
