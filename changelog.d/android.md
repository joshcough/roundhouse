- Roundhouse on Android (story #250): the board and its chat on an Android phone or tablet, in a Capacitor shell
  (`android/`, docs/android.md). It pairs with your Mac's bridge through the relay or by address (scan the QR code or
  paste its text, then type its code at the Mac), shows Claude's notes as notifications while it is in the background,
  and never approves anything. The Mac's pairing dialog names it ("The Android app named ..."), and its chat messages
  show "Android". Release build for Google Play ready (`android/tools/build.sh --release`); not in the store yet.
- A board on another bridge (a browser, or the Android app) now finds a relay socket that died without a word: it
  pings, and one that does not answer within 15 s is dropped and opened again, instead of showing the last copy of the
  board until the next change it sends.
- In the Android app, a device paired with no Mac stays on Settings, Connection (no board of a bridge that is not
  there), the profile in use can be deleted (the way to unpair), and Delete asks a question with a Destructive answer.
