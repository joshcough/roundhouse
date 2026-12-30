# The native app (iPhone, iPad, Apple Silicon Mac)

The app is the web board in a native shell, plus what a web page cannot do: push notifications, the Allow / Deny sheet
(behind Face ID or the passcode), dictation, Siri and Shortcuts. It lives in `app/`; its Swift package is `swift/`
(vendored into `app/vendor/BridgeChat`, with the built board in `app/vendor/Board`). Bridge app id: `chat`.

The app shows the same board as the browser; at phone width it looks like [this](images/phone.png). Screenshots of the
app itself, taken in its demo mode: [iPhone](images/app-iphone-chat.png), [iPad](images/app-ipad-board.png); the App Store set is in
[app-store/screenshots](app-store/screenshots/). Setting it up end to end: [setup.md](setup.md#7-phones-and-ipads).

## Build it

Needs an Apple Silicon Mac, Xcode 27.2 or newer with the iOS platform, `brew install xcodegen`, and an Apple developer
account.

1. **Your team id.** Copy `app/App/Signing.local.xcconfig.example` to `app/App/Signing.local.xcconfig` and put your team
   id in it, or set `ROUNDHOUSE_TEAM_ID` and the build scripts write that file. It is gitignored.
2. **Bundle ids.** `app/App/project.yml` still carries the original author's ids. Change every
   `PRODUCT_BUNDLE_IDENTIFIER` (and `STORE_BUNDLE_ID`) to ids your team owns. A free personal team cannot sign Push:
   also delete the `SystemCapabilities` block and the targets' `entitlements` blocks.
3. **Build and run.**
   - Mac: `app/tools/build-mac.sh --release` installs `~/Applications/NR Chat Dev.app` and opens it. It talks to
     `http://127.0.0.1:8787` first; the installer puts the bridge on 8788, so type `http://127.0.0.1:8788` (or the port it printed) in Settings, the
     gear.
   - iPhone or iPad: `DEVICE=<udid> app/tools/build-ipad.sh` (or set `ROUNDHOUSE_IPHONE_ID` / `ROUNDHOUSE_IPAD_ID`; ids
     from `xcrun devicectl list devices`). It writes the gitignored `App/Sources/Secrets.swift` with this Mac's
     Tailscale name, so Settings come pre-filled. `--build-only` builds and signs without installing.

### Allow the widget

The widget and the app share an App Group, which Apple must allow on both App IDs. Automatic signing with an App Store
Connect key cannot add it. Until it is there, `build-ipad.sh` leaves out the widget and the Live Activity and prints
"Widget left out" with the reason; everything else in the app is the same. `ROUNDHOUSE_WIDGET=1` or `0` forces it.

To allow it, sign in at [developer.apple.com/account/resources](https://developer.apple.com/account/resources) as the
Account Holder or an Admin (with your own ids if you changed them):

1. **Register the group.** Identifiers, the add button (+), **App Groups**, Continue. Enter a description and the
   identifier `group.com.joshcough.nightroll.chat.dev`, Continue, Register.
2. **The app's App ID.** Identifiers, `com.joshcough.nightroll.chat.dev`, Edit. Tick **App Groups**, click Configure,
   select the group, Continue, Assign, Done. Then Save, and Confirm if a warning appears.
3. **The widget's App ID**, `com.joshcough.nightroll.chat.dev.widgets`. If it is not in the list, register it first:
   the add button (+), **App IDs**, Continue, type App, Continue, a description, **Explicit**, that id, tick
   **App Groups**, Continue, Register. Then give it the group as in step 2: Edit, App Groups, **Configure**, select
   the group, Assign, Save. Ticking the box alone is not enough: Apple then signs the widget with no group, and an
   App Store Connect key cannot assign it ("Authentication failed: Make sure a bearer token was provided"). The check
   says "is not assigned to" when an active development profile shows this.
4. Run `app/tools/build-ipad.sh` again. It should print "Widget included".

Changing an App ID makes the provisioning profiles that contain it invalid. The profiles Xcode manages are not listed on
the site and need nothing by hand: the next build asks for new ones. A profile you made yourself must be regenerated
(Profiles, the profile, Edit, Generate). If a build keeps using an old profile, move the files out of
`~/Library/Developer/Xcode/UserData/Provisioning Profiles` (older Xcode: `~/Library/MobileDevice/Provisioning Profiles`)
and build again. The TestFlight app has its own App ID and is not affected.

Apple's pages: [register an app group](https://developer.apple.com/help/account/identifiers/register-an-app-group/),
[enable app capabilities](https://developer.apple.com/help/account/identifiers/enable-app-capabilities/),
[register an App ID](https://developer.apple.com/help/account/identifiers/register-an-app-id/),
[edit or regenerate profiles](https://developer.apple.com/help/account/provisioning-profiles/edit-download-or-delete-profiles/).

## Settings

The board's gear opens Settings. **Connection** lists your profiles, one card per Mac, and each card says the same
three things: its **Address** (or "Not set"), its **Relay** (paired, and through which relay, or "Not set") and which
one it **Uses**. **Edit** opens one sheet with both: the Mac's address on your network, like
`http://192.168.1.20:8788`, with its token, and the relay pairing with Pair (the camera). **Add profile** is the same
sheet. A profile with both is Automatic: the app talks to the Mac directly when the address answers and through the
relay elsewhere; "Which one to use" in the sheet still lets you pick Address only or Relay only. The bridge must listen
on the network for an address to work (`--host 0.0.0.0` with a token). The Mac's list of paired devices is one line
under the profiles that opens.

**Share with my other apps** (under the profiles, on by default): apps built with the same package by the same team, on
the same device, use the Macs you set up here, and Roundhouse uses theirs, with nothing to enter again. They are kept in
the device's keychain, never in iCloud. Off: Roundhouse keeps its Macs to itself and the other apps keep the ones they have.

![Settings, Connection: a profile's card](images/settings-after.png) ![The sheet that edits it](images/settings-after-automatic.png)

## Lock Screen, Dynamic Island and widgets (iPhone)

While workers run, a Live Activity shows how many are working and how many cards wait on you, on the Lock Screen and
in the Dynamic Island; it ends when both reach zero. A widget (small, medium, and three Lock Screen sizes) shows the
same numbers plus the For you to-dos; a tap opens that lane. Settings, Notifications, **Lock Screen** has two switches:
the Live Activity (on) and **Show names on the Lock Screen and widgets** (off: numbers only). Its status line says whether the Mac
updates it by push while the app is closed, or only while the app is open (push not set up; see [apns.md](apns.md)).
The widget extension ships in the dev app only for now, and only once Apple allows it ([Allow the widget](#allow-the-widget)).

![Lock Screen](images/live-activity/la-3-lock-screen.png) ![Dynamic Island](images/live-activity/la-2-dynamic-island-expanded.png) ![Medium widget](images/live-activity/widget-medium.png)

## Reaching the bridge from a phone

The bridge listens on `127.0.0.1` only. From a phone, use Tailscale on both ends and `tailscale serve` on the Mac
([install.md](install.md), "Your phone or iPad"). The app's Allow / Deny goes to the bridge's tailnet decision listener
(`BRIDGE_DECIDE_ADDR`, plain http): add your Mac's tailnet IP to the ATS exceptions in `app/App/project.yml` (the
comment there shows where).

Push needs an Apple Push key for the app's bundle id on your Mac ([apns.md](apns.md)). Only the owner of the bundle id
can make that key.

## Tests

- `app/tools/unittest.sh [Class[/test]]`: unit tests (App/Tests) on a simulator, against BridgeChat's in-process
  StubBridge, never a real bridge.
- `app/tools/uitest.sh [Class[/test]]`: UI tests (App/UITests) the same way.
- `cd swift && swift test`: the Swift package.

Simulators are silent. Both scripts set the simulator's own volume to 0 before it boots and keep it there for the run
(`tools/sim-silent.sh`); if that does not take, the simulator is shut down and nothing runs. Any other simulator run on
a Mac someone works at goes through it too: `tools/sim-silent.sh run -- <command>`, `tools/sim-silent.sh boot <udid>`, or
`tools/sim-silent.sh now <udid>` right after a boot of your own (`boot` is the reliable one: the 0 is in the simulator's data before it starts, while a
0 set after a bare boot of a fresh device can fail). A run watches only its own simulators: the udids in its command or in `SIM`, and those it
creates or boots. Another run's are left to that run's watch; one that nobody watches is set to 0 too, and shut down when it
is still not silent `SIM_SILENT_GRACE` (180) seconds after its boot. A simulator created or booted that way keeps volume 0 locked
in its own data, for later boots too (`chmod -R u+w <device data>/var/run/simulatoraudio` undoes it). Delete such a simulator with
`tools/sim-silent.sh delete <udid>`: a bare `simctl delete` cannot empty the locked folder and leaves gigabytes behind in
a `Deleting-` folder in the user's temporary folder. The optional hook `claude/hooks/no-loud-sim.sh` (`claude/tools/install-sim-guard.sh`)
refuses a `simctl boot` or a simulator `xcodebuild test` that does not.

`unittest.sh` and `uitest.sh` pick a booted iPhone simulator, else the first available one, and print which (`SIM=<udid>` picks
another; `BUILD_ARGS="K=V ..."` adds xcodebuild arguments to the build). CI runs each macOS job only when what it reads
changes: the Swift package tests for `swift/`, `tests/fixtures/` or `tests/contract/`; the vendored copy's check and tests
for `app/vendor/`; the vendor check and the app's unit tests (`unittest.sh`, on a simulator, with compilation caching and
no index store) for `app/`, `swift/` and the test inputs (it re-vendors them first). The UI tests are built there, not run.
The unit-test bundle links no BridgeChat product of its own: it compiles BridgeChatTestSupport's sources and uses the
app's BridgeChat, since a second copy in the test host crashed it (to-do #316).

## How it works

On the iPhone, the iPad, and a Mac on another machine's bridge, the app shows the board bundled in the app
(`nr-board://app/board/`), which has no network of its own (CSP `connect-src 'none'`): every bridge call is a message to
BridgeChat's BoardRelay, which checks it and adds the token. A Mac on its own bridge shows the keyed board at
`http://127.0.0.1:<port>/board/`. The page never decides an approval: its buttons open the native Allow / Deny sheet.

While the microphone is on, the chat's own Stop ends it. When that Stop cannot be seen (another panel, Settings over it, a page
that does not answer) the app shows a "Listening · Stop" bar under the board (`MicSign`, to-do #3256).

Hands-free is offered by one switch, `BoardHandsFree.ready` (to-do #3256): off until a real iPad has heard, sent and read with to-do #3255's repair. The default `handsFreeOffered` on one device (or launching with `-handsFreeOffered YES`) overrides it.

Hands-free (story #323, docs/plans/2026-12-18-hands-free.md): the chat's round hands-free button listens, sends what you said after a pause, reads Claude's answer aloud, then listens again. "Stop" (alone), a tap anywhere, the capsule's Stop, leaving the screen or a sheet ends it. The board runs the loop (`Component/HandsFree.purs`, a pure state machine); the app only listens, speaks and keeps time (`BoardHandsFree`), on an echo-cancelled audio session, with the recogniser off while it speaks and a sustained voice cutting the reading off. A question card is read with its options and answered by saying one; an Allow / Deny card is read, then hands-free ends: no voice ever decides it. Dictation stays on the device when that setting is on; no clip goes to the Mac. The microphone opens with Apple's voice processing, which gives an iPad's microphone 3 to 9 channels; `MonoMic` takes the first, because `AVAudioConverter` makes silence of more than two without an error (to-do #3255). With no sound within 1.5 s `HandsFreeAudio` opens it again without voice processing (no interrupting then), and with none after that it ends and says so. A sentence ends `handsFreePause` after the last word the recogniser gave, held open by the voice for 1 s more at most, so a loud room cannot keep it open; `tools/hands-free-replay.sh` measures it with files, without sound. The app tells the page each stage (`event: "stage"`: permission, opening, listening, hearing, ending) for the one line over the box. `HandsFreeLog` keeps the last 5 sessions (times, channels, levels, why; never words): Settings > Dictation > Copy. Knobs (defaults): `handsFreePause` (1 s), `handsFreeGateDb` (-35), `handsFreeBargeIn` (on). In tests and on every simulator it makes no sound: `NR_FAKE_DICTATION` takes `turns` (one list of words per listen) and `NR_FAKE_SPEECH` (`{"seconds": 2, "bargeIn": [1]}`) times the silent voice.

Siri: "Tell Claude in Roundhouse" sends a message without opening the app (the phone must be unlocked); "What needs me
in Roundhouse" counts open cards, ready To do rows and working helpers.

## Connect your AI (BridgeChat, for apps that embed it)

A host app can let a person paste their own key for Anthropic, OpenAI, Google or OpenRouter; the Ask chat then calls that
company straight from the device. Roundhouse's own app does not offer it; it is for apps that embed BridgeChat.

- Opt in: `ChatHost.offersConnect = true`; `ChatHost.connectWords` (optional) is the note, in the app's words, when no key
  is connected and there is no address. Set `AIConnect.payloadWords` at launch ("the open document"): the consent card and
  the sheet say what each message carries. Show the sheet from the app's Settings with
  `.connectAISheet(isPresented:onDismiss:) { ConnectAIView(onDevice:onDeviceInUse:otherServer:) }` (full screen at
  accessibility text sizes, a large sheet otherwise); `ChatHost.serverSettings` opens the app's own server settings
  from the sheet's Other server row; the AI window shows it from the empty Ask chat and from the
  on-device blocked line. Ids: `BridgeChatID.connect*`. `AIConnect.thisDeviceWords` is the This device row's line (what
  the app's on-device model can and cannot do); `AIConnect.settingsStatus(usingThisDevice:)` the one line under the
  app's Settings button. `ConnectAIModel.preview(_:provider:model:)` puts the sheet in each `ConnectAIPreview` state for a
  snapshot (no storage, no network).
- The sheet draws in the style guide's Night palette (written out in `ConnectAIView.swift`, as BridgeChat imports no
  app theme), full height, with "Test and save" its one Primary.
- Storage, apart from the bridge's: the key in its own Keychain item (service `<bundle id>.ai-connect`, account `key`,
  not synchronized, after first unlock); the company, model and in-use flag in `aiConnectProvider`, `aiConnectModel`,
  `aiConnectInUse`. Nothing here reads or writes `bridgeURL`, `bridgeToken` or `aiModel`, so profiles, the relay, push,
  the monitor and the agents keep the bridge and never see the key. Test saves a key only after the company accepted it.
- The direct road: only the Ask chat (`ChatSession`) builds a company config (`AIConnect.config`), and only while a key
  is connected and in use (picking this device, another server or a bridge model clears the flag; the key stays). A
  company `BridgeClient` never asks `NativeRelay` or `BridgeRoad`, sends the company's own auth only (`x-api-key` and
  `anthropic-version` for Anthropic, Bearer for the rest; no `x-nr-*`, no app key), and sends only its model list and
  the chat; every other route answers 404 on the device. Anthropic speaks Messages (`AnthropicWire`), the others
  chat-completions. A company turn writes no resume marker; a failed one says what happened and puts the question back.
- First message to a company: an in-panel Send / Cancel card, once per company (`AIConsentCard`). Its buttons stay pinned inside the safe area; only the words scroll.
- No key, no address, no on-device model that can answer: the empty chat shows "No AI is connected yet." beside a
  "Connect your AI…" button; a send then leaves one note, "Not sent. No AI is connected yet.", the words go back to the
  box, and nothing is sent.

## Vendored code

- `app/vendor/BridgeChat`, `app/vendor/Board`: `swift/` and `bridge/board/` from one commit of this repo
  (`app/tools/bridgechat-sync.sh --ref <sha>`; `--check` verifies them). Made on main only, by CI after each merge
  (`tools/regen-main.sh`); a branch never commits them. The app's build and test scripts run `--ensure` first, which
  re-vendors from HEAD when a branch changed `swift/` or the test inputs (docs/setup.md, "Generated files and the changelog").
- `app/vendor/RoundhouseUI`: the palette and header, a frozen copy.
