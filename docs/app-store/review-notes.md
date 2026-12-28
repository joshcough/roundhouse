# App Review: how a reviewer can use the app, and the risks

## The problem

Roundhouse AI shows what a Mac running the Roundhouse bridge and Claude Code sends it. An App Store reviewer has an
iPhone or iPad and no such Mac. Before the demo mode, a fresh install with no address set opened the board, which only
said that the bridge was not answering: a rejection under Guideline 2.1 (App Completeness: "we were unable to review
your app") and maybe 4.2 (Minimum Functionality).

**Built (option A below).** The App Store build (`app/tools/testflight.sh --store`) has no built-in address, so a fresh
install opens on first-run setup: **Connect to your Mac** and **Try the demo**. The demo runs `DemoBridge` (BridgeChat),
the same `StubBridge` the UI tests use, inside the app on `127.0.0.1`, seeded with made-up rows. The header says
**Demo**; Settings, Connection offers the demo too and leaves it (Use on another profile). `DemoUITests` and the store
screenshots (`StoreShotsUITests`) run against it.

## What existed before the demo

- **`StubBridge`** (then in the test-support target; now `swift/Sources/BridgeChat/StubBridge.swift`): an in-process HTTP
  server on `127.0.0.1` (Network framework, ephemeral port) that answers every route the app and the bundled board
  read: status, the chat thread, notes, agents, to-dos, the to-do graph, changes, permission and question cards,
  Allow / Deny. The UI tests seed it and point the app at it. It lived in the test-support target, so no app build
  included it.
- **Fixtures with neutral made-up data**: `ChangesFixture.swift` (now in BridgeChat too) and `TodoGraphFixture.swift`.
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

As built (the plan, kept for the record):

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

Paste as is (4000 characters at most; this text is about 2500); the demo mode is in the build. The VPN paragraph
answers App Review's automated VPN question (below):

```
Roundhouse AI is the iPhone and iPad companion for Roundhouse, a free, open source tool (github.com/joshcough/roundhouse) that runs on the user's own Mac next to Claude Code, a command-line coding assistant. The app shows the Mac's coding agents, to-dos and pull requests, lets the user chat with the session on the Mac, and lets them Allow or Deny commands the agents ask to run.

No account or sign-in exists. If another app of ours is on the same device, the two share the Macs the user connected, through the device's keychain (our own team's group; never sent to us, not in iCloud). Settings > Connection > "Share with my other apps" turns it off.

To review without a Mac: on the first screen, tap "Try the demo". The app then runs a built-in demo bridge on the device with made-up data: chat with the session (it answers with sample replies), the Work, To do and MRs tabs, and a permission card (tap "Allow or deny in the app"; Allow asks for Face ID). Settings (the gear) shows the connection options a real user would use: a direct address on their network, or an end-to-end encrypted relay paired by scanning a QR code shown on their Mac.

Permissions: camera (attach a photo; scan the Mac's pairing code), microphone and speech recognition (dictation), Face ID (before allowing a command), local network (to reach the user's Mac).

The developer runs no server and collects no data. The app talks only to the user's own Mac, directly or through an end-to-end encrypted relay the user's Mac picks.

VPN: the app has no VPN features. It does not use NetworkExtension, has no VPN entitlement, creates no VPN configuration or tunnel, and does not route, filter or inspect the device's traffic. It makes ordinary HTTP and WebSocket connections to the user's own Mac only: at an address the user enters (their home network, or a VPN such as Tailscale that the user runs separately; the "Direct · VPN" label and help text only describe that), or through the end-to-end encrypted relay. It collects no user information through any VPN, and no data is shared with third parties; a paired relay (by default the public ntfy.sh service, or the user's own) passes only end-to-end encrypted messages it cannot read.
```

Fallback (option C), only if a build without the demo were ever submitted: replace the "To review without a Mac"
paragraph with a link to a screen recording of the app against a real Mac.

## The automated "VPN functionality" hold (1.0, build 13)

App Review held 1.0 with an automated message: "the app contains VPN functionality", asking what user information the
app collects using VPN, for what purposes, and whether it is shared with third parties.

The app has no VPN. Build 13 was checked:

- Entitlements: only `aps-environment` (production), the team and app ids, `beta-reports-active`. No
  `com.apple.developer.networking.networkextension`, no personal VPN.
- Linked frameworks: Network.framework (`NWPathMonitor` to notice a network change, `NWListener` for the demo bridge
  on `127.0.0.1`), never NetworkExtension. No embedded frameworks, no extensions (`PlugIns`), no Tailscale or
  WireGuard code.
- Info.plist: `NSLocalNetworkUsageDescription` and ATS `NSAllowsLocalNetworking`, for the user's Mac on their network.
- Text: the native binary has no "VPN" or "Tailscale" string. The bundled board (`Board/board.js`) has the
  connection label **Direct · VPN** (shown when the Mac's address is a `*.ts.net` name, in `100.64.0.0/10` or
  `fd7a:115c:a1e0::/48`) and help text ("On your network or VPN, with the bridge's port", "the same network, a VPN,
  another port on this Mac"). The store description says "directly over your home Wi-Fi or a private VPN".

Those words, most likely the description's and the label's, set the automated check off. No new build is needed: the
store build ships nothing VPN-like to remove. If it ever comes back, the words could change ("Direct · VPN" to
"Direct · private network", the description's "or a private VPN" dropped), but that is wording, not a feature.

The VPN paragraph is in the notes above. The reply in App Store Connect (the owner sends it; it says the same at more
length):

```
Roundhouse AI does not have VPN features. It does not use the NetworkExtension framework, has no VPN or Network Extension entitlement, creates no VPN configuration or tunnel, and does not route, filter or inspect the device's network traffic.

What the app does: it is a client for the Roundhouse bridge, free open source software the user runs on their own Mac. The app makes ordinary HTTPS/HTTP and WebSocket connections to that Mac only: directly, at an address the user enters (on their home network, or on a VPN the user already runs separately, such as Tailscale), or through an end-to-end encrypted relay the user pairs by scanning a QR code shown on their Mac. The word "VPN" appears in the app only in connection help text and in a status label ("Direct · VPN") that tells the user their Mac's address is on such a network.

1. What user information is collected using VPN? None. The app has no VPN, and the developer collects no user data and runs no server.
2. For what purposes? Not applicable. The messages, photos and Allow/Deny answers the user sends go only to the user's own Mac, to drive the Claude Code session running there.
3. Will the data be shared with third parties? No. If the user pairs a relay, messages pass through the relay their Mac chooses (by default the public ntfy.sh service, or one they run themselves), encrypted end to end on their devices; the relay cannot read them.

We have added this clarification to the App Review Information notes.
```

## Guideline risks and the answers

| Guideline | Risk | Answer |
|---|---|---|
| **2.1** App Completeness | Reviewer cannot get past "bridge not answering". | The demo mode; the notes above say where it is. |
| **2.3** Accurate Metadata | Screenshots must show the app in use. | They do: the real app in its demo mode, no mock-ups, so what the reviewer sees matches them. |
| **2.3.7 / 5.2.1** Trademarks | "Claude" is another company's mark. | Not in the name, subtitle or keywords; the description says the app *works with* Claude Code, which is allowed. Siri's "Tell Claude in Roundhouse" names the assistant the same way. |
| **4.2** Minimum Functionality | "Just a web view". | Native pieces beyond the bundled board: Face ID approvals signed in the Secure Enclave, the end-to-end encrypted relay, push with Allow / Deny on the notification, dictation, Siri and Shortcuts intents, camera attachments, profiles. Say so if asked. |
| **4.2.3** Works on its own | Needs a Mac. | Like an SSH or remote-desktop client: a client for software the user runs. The demo works with nothing else installed. |
| **5.1.1** Data collection, sign-in | Asking for data without need; forcing an account. | No account at all; every permission string says why (`app/App/project.yml`), and each is asked only when used. |
| **5.1.2** Data use and sharing (AI) | Since late 2025 Apple asks apps that send personal data to a third-party AI to say so and get consent. | The app sends nothing to an AI service. It sends the user's messages to the user's own Mac, where the user's own Claude Code installation (their account, their choice) handles them. The privacy policy says so. |
| **2.5.1 / 2.5.2** | Downloading code; private APIs. | The board is bundled in the app (`app/vendor/Board`, served by a scheme handler), not downloaded. |
| **3.1** Payments | n/a | Free, no in-app purchase. |
