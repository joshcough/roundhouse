# Changelog — Roundhouse

Every user-visible change adds its lines in the same push as a new file,
app/changelog.d/<branch>.md ("- " lines, no heading), never under
"Unreleased" here: GitHub cannot merge two PRs that both add a line here.
Plain words, what the person sees. When a build ships,
`node tools/changelog.mjs --release "<version>" --dir app` turns Unreleased
and the entry files into the version heading and a fresh "Unreleased" starts.

## Unreleased

## 1.1 (2026-12-23)

The app's part of Roundhouse 1.1; CHANGELOG.md at the top of the repo has the whole list.

- The app is the board now, on iPhone and iPad: Chat, Work, To do, PRs, Plan and Jira, with the app's own dictation,
  camera, push and Siri. One Settings, in tabs.
- Away from home: pair by QR code through your own end-to-end encrypted relay. **Automatic** uses the Mac's address at
  home and the relay elsewhere, and finds the Mac again when its address changes. The header says Direct, VPN, Relay or
  Offline.
- Profiles: one per Mac, switched with no restart. Several iPhones and iPads can pair with one bridge.
- Allow or Deny on the notification itself (Allow asks for Face ID); a "Your turn" push; the icon's number counts what
  waits on you.
- iPhone: a Live Activity and Home and Lock Screen widgets.
- Hands-free: the app listens, sends after a pause and reads Claude's answer aloud.
- Dictation shows your words as you speak and stays on the device unless you pick "then your Mac".
- Attach any file; big photos are made smaller first and show their progress.
- The chat keeps your place and its history on the device, and holds a message until the bridge is back.
- **Try the demo** on first run, for a device with no Mac yet.
- Siri: "Tell Claude" and "What needs me?" (unlock first to send).

## 1.0 (TestFlight builds 3–4, 2026-12-04)

First TestFlight build, to the user only.

- Agents panel: the Mac session's helpers with their thread and report; Pause or Resume a row; waiting rows are blue and say what they wait on; Running and Finished tabs.
- Pictures from Claude appear in the chat (tap for full screen, pinch to zoom, Share or Save); your sent pictures show a thumbnail.
- Reply to a message by swiping right or long-pressing it.
- Ticks and a typing bubble show when Claude has seen and is answering your message.
- The chat stays at its end unless you scroll up, and sending jumps to the end.
- Settings: a Notifications switch, and Clear chat moved there from the header.
- Approval cards show a plain "what" line and "Why it asks".
- New look: dark panel colours, a periwinkle "CHAT" header, and a new app icon and mascot.
