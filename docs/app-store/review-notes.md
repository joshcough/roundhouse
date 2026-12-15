# App Review: how a reviewer can use the app, and the risks

## The problem

Roundhouse AI shows what a Mac running the Roundhouse bridge and Claude Code sends it. An App Store reviewer has an
iPhone or iPad and no such Mac. Today a fresh install with no address set opens the board, which only says that the
bridge is not answering. A reviewer who sees that rejects the app under Guideline 2.1 (App Completeness: "we were
unable to review your app") and maybe 4.2 (Minimum Functionality).

## What already exists

- **`StubBridge`** (`swift/Sources/BridgeChatTestSupport/StubBridge.swift`, about 680 lines): an in-process HTTP
  server on `127.0.0.1` (Network framework, ephemeral port) that answers every route the app and the bundled board
  read: status, the chat thread, notes, agents, to-dos, the to-do graph, changes, permission and question cards,
  Allow / Deny. The UI tests seed it and point the app at it; the screenshots in `screenshots/` come from it. It lives
  in the test-support target, so no app build includes it today.
- **Fixtures with neutral made-up data**: `ChangesFixture.swift` and `TodoGraphFixture.swift` in the same folder.
- **Profiles** (`AppProfiles`, BridgeChat `Profiles.swift`): the app already switches between several bridges by
  address without a restart, and the bundled board's Settings add and switch them.
- **ATS**: `127.0.0.1` is already allowed over plain http (`NSAppTransportSecurity` in `app/App/project.yml`).
- There is no demo mode and no public demo bridge.

## The options

| Option | Work | Verdict |
|---|---|---|
| **A. In-app demo mode** on the stub bridge | About 1.5 days | **Recommended** |
| B. A public demo bridge on the internet | Days, plus running costs | No |
| C. Demo video only, in the review notes | 1 hour | Fallback only |

**B is out:** a real bridge runs a real Claude Code session with a shell on a real Mac. Opening that to strangers is
a security hole, costs Claude usage for every reviewer tap, and needs a Mac that is always on. A fake bridge on a
server is just option A with a server to run, a URL to keep alive, and data the developer would then collect (see
[privacy.md](privacy.md), "When this must change").

**C alone is weak:** Apple does accept a video for apps that need hardware the reviewer lacks, but a companion app
that shows nothing without the Mac also invites a 4.2.3 ("should work on its own") rejection, and every update goes
back to review with the same video.

## Recommendation: A, a "Try the demo" mode

Describe, do not build yet (a to-do for after the open pull requests merge):

1. **Move the stub into the app.** A `DemoBridge` in the `BridgeChat` target (not the test-support one), built from
   `StubBridge`'s server and the fixtures, so the UI tests and the demo share one stub. Seeded at start with the same
   made-up rows as the screenshots: three running workers and two finished ones, to-dos for you and for Claude,
   stacked pull requests with failing checks and comments, a question card with a default, and one permission card.
2. **Canned replies.** A message sent in the demo gets one of a few short scripted notes ("This is the demo: on your
   Mac, Claude Code would answer here..."), so the chat visibly works. Allow / Deny resolves the card locally (Face ID
   still asks, as for real). No network beyond the device's own loopback.
3. **The way in.** On the board's "bridge is not answering" state and on the very first launch with no address: a
   **Try the demo** button next to **Connect to your Mac**. It adds a profile named "Demo" pointed at the local stub
   and makes it live; Settings' profile list switches back. The header says **Demo** so nobody mistakes it for a real
   Mac.
4. **Tests.** A UI test that taps Try the demo on a fresh install and sees the rows, sends a message and gets a reply,
   and Allows the card; plus the store screenshots taken from the demo instead of a seeded test.

Estimate: about 1 day for 1 to 3 and 0.5 day for 4, one worker. It also helps real users: they can look around
before installing the bridge.

## Text for App Review Information > Notes

With the demo mode shipped (paste as is, 4000 characters at most):

```
Roundhouse AI is the iPhone and iPad companion for Roundhouse, a free, open source tool (github.com/joshcough/roundhouse) that runs on the user's own Mac next to Claude Code, a command-line coding assistant. The app shows the Mac's coding agents, to-dos and pull requests, lets the user chat with the session on the Mac, and lets them Allow or Deny commands the agents ask to run.

No account or sign-in exists.

To review without a Mac: on the first screen, tap "Try the demo". The app then runs a built-in demo bridge on the device with made-up data: chat with the session (it answers with sample replies), the Work, To do and MRs tabs, and a permission card (tap "Allow or deny in the app"; Allow asks for Face ID). Settings (the gear) shows the connection options a real user would use: a direct address on their network, or an end-to-end encrypted relay paired by scanning a QR code shown on their Mac.

Permissions: camera (attach a photo; scan the Mac's pairing code), microphone and speech recognition (dictation), Face ID (before allowing a command), local network (to reach the user's Mac).

The developer runs no server and collects no data. The app talks only to the user's own Mac, directly or through an end-to-end encrypted relay the user's Mac picks.
```

Until then (option C), replace the "To review without a Mac" paragraph with a link to a screen recording of the app
against a real Mac (upload it to App Review Information > Attachment, or an unlisted video link), and expect
questions.

## Guideline risks and the answers

| Guideline | Risk | Answer |
|---|---|---|
| **2.1** App Completeness | Reviewer cannot get past "bridge not answering". | The demo mode; the notes above say where it is. |
| **2.3** Accurate Metadata | Screenshots must show the app in use. | They do: the real app against the stub bridge, no mock-ups. Retake them from the demo once it ships, so what the reviewer sees matches. |
| **2.3.7 / 5.2.1** Trademarks | "Claude" is another company's mark. | Not in the name, subtitle or keywords; the description says the app *works with* Claude Code, which is allowed. Siri's "Tell Claude in Roundhouse" names the assistant the same way. |
| **4.2** Minimum Functionality | "Just a web view". | Native pieces beyond the bundled board: Face ID approvals signed in the Secure Enclave, the end-to-end encrypted relay, push with Allow / Deny on the notification, dictation, Siri and Shortcuts intents, camera attachments, profiles. Say so if asked. |
| **4.2.3** Works on its own | Needs a Mac. | Like an SSH or remote-desktop client: a client for software the user runs. The demo works with nothing else installed. |
| **5.1.1** Data collection, sign-in | Asking for data without need; forcing an account. | No account at all; every permission string says why (`app/App/project.yml`), and each is asked only when used. |
| **5.1.2** Data use and sharing (AI) | Since late 2025 Apple asks apps that send personal data to a third-party AI to say so and get consent. | The app sends nothing to an AI service. It sends the user's messages to the user's own Mac, where the user's own Claude Code installation (their account, their choice) handles them. The privacy policy says so. |
| **2.5.1 / 2.5.2** | Downloading code; private APIs. | The board is bundled in the app (`app/vendor/Board`, served by a scheme handler), not downloaded. |
| **3.1** Payments | n/a | Free, no in-app purchase. |
