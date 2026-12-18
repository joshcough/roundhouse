# Live Activity and widgets: workers running, what needs you (story #325)

The owner asked: "figure out what all the competitors have in each of our apps, especially Roundhouse, and just try to
aggressively match them with features". Grok Build's iOS app shows a Live Activity with the count of working agents
and "Input Needed"; Claude and ChatGPT push when work finishes. This adds a Live Activity (Lock Screen and Dynamic
Island) and Home / Lock Screen widgets to Roundhouse.

Done-test (story #325, word for word):

- AC1: While at least one worker runs, the iPhone shows a Live Activity (Lock Screen and Dynamic Island) with the count
  working and the count waiting on you; it ends when both reach zero.
  Proof: app unit tests on the start / update / end decision; a UI test that starts a real Live Activity in a silent
  simulator, then screenshots the Dynamic Island (app in the background) and the Lock Screen; the same test drives the
  counts to zero and checks the activity ended.
- AC2: The Live Activity updates from the bridge by push, so it is right while the app is closed; with push not set up
  it updates only while the app is open and Settings says so.
  Proof: bridge tests (`tests/activity.test.mjs`): a count change sends `apns-push-type: liveactivity` to the
  activity's token on topic `<bundle>.push-type.liveactivity`, with start / update / end events; push off sends
  nothing; app unit test on the Settings line in each case.
- AC3: A Home Screen and Lock Screen widget shows workers running, cards and questions waiting, and ready For you
  to-dos; a tap opens that lane.
  Proof: rendered PNGs of systemSmall, systemMedium, accessoryRectangular, accessoryCircular, accessoryInline; unit
  tests on the lane links and on `onOpenURL` routing to ShellRouter lanes.
- AC4: No worker label, command or message text is shown on the Lock Screen unless a Settings switch turns it on (off
  by default). Proof: bridge test (no `detail` in any push unless the registration says `details: true`); app unit
  test (snapshot and local updates carry no detail with the switch off); screenshot of the Settings switches.
- AC5: Tests cover the bridge's activity payload and the counts; screenshots of the Lock Screen and the widget are
  attached. Proof: the above, attached to the PR.
- AC6 (owner): see "Portal" below.

## The counts (one rule, in the bridge)

New pure module `bridge/activity.mjs` (imports nothing but its own helpers; a test pins that):

- `working`: live worker rows in state `running` or `waiting` (agents.mjs `liveWorkerRows` minus `paused`: a paused
  worker is not running). Jobs, services and agents started by agents are not counted (the Work tab's rule).
- `cards`: open, unexpired permission / blocked cards; `questions`: open, unexpired question cards.
  `waiting = cards + questions` ("needs you"). For-you to-dos are NOT in `waiting`: they are a backlog, and the
  Live Activity would never end.
- `forYou`: ready for-you to-dos (`todosForYouCount`, the badge's half), for the widget only.
- `detail` (privacy-gated text): with a card open, the first card's push title (`askAlert(a).title`, e.g.
  `Worker "Fix the build" needs your OK`; never the command); else up to two working worker labels,
  `Working: A, B`. Cut to 80 characters.

`GET /v1/status` gains `activity: {working, waiting, cards, questions, forYou, detail}` (status is keyed; the app
drops `detail` unless the switch is on). The agents half is cached by agents.json's identity (ino, mtime, size) like
`badgeTodos`, recomputed at most every 10 s because `show` is time-dependent.

## Push-to-update (AC2)

Registration: `POST /v1/apns/register` (existing route, already allowed over the relay) takes an optional
`la: {on, details, widget, start?, token?}`: `start` is the iOS 17.2+ push-to-start token, `token` the running
activity's update token (hex, 32 to 400 characters), `on` the Live Activity switch, `details` the privacy switch,
`widget` the app has the widget extension. Stored on the device row in devices.json. A registration is a full
refresh, as today: a body without `la` (an older app, another app) leaves the device with none.

`bridge/activity.mjs` plans each device's push (pure, tested):

| counts now | device has | push |
|---|---|---|
| working + waiting > 0, state changed | `token` | `event: update` |
| > 0, no `token`, has `start`, no start sent in the last 10 min | `start` | `event: start` (attributes-type `WorkActivityAttributes`, alert "Roundhouse" + count line, no sound) |
| both 0, last sent was not an end | `token` | `event: end`, `dismissal-date` now |

Payload `{aps: {timestamp, event, "content-state": {working, waiting, detail?, at}, "stale-date"}}` (forYou only in the widget payload); `detail`
only when the device registered `details: true`. Headers: `apns-push-type: liveactivity`, `apns-topic:
<bundleId>.push-type.liveactivity`, priority 10 for start, end and a rise in `waiting`, else 5.
A 410 / BadDeviceToken on an activity token drops that token only (the device stays). `bridge/apns.mjs` gets
`notifyActivity(state)`; the JWT and HTTP/2 send are shared with the other pushes.

Rules the table needs to work (review):

- (review) The start payload must also carry `attributes: {}` (WorkActivityAttributes has no fixed fields) beside
  `attributes-type`, and an `alert` with title and body: iOS drops a start push without `attributes`.
- (review) After an `end` is sent the bridge deletes that device's `la.token`: an ended activity's token is dead, and
  with it kept the next rise would be an `update` to nothing and no activity would ever start again. The app does the
  same when it ends the activity itself (re-registers without `token`).
- (review) One `start` per run, not one per 10 min: after a start, no other start to that device until its `token`
  arrived or the counts went back to zero. A force-quit app never reports the token, and a start every 10 min would
  stack a new Live Activity (with a banner) each time. Every start and update carries `stale-date` = now + 15 min, so
  an activity the bridge cannot reach (no token, so no `end` either) shows as stale, not as a live wrong number.
- (review) "State changed" compares `working, waiting` (and `detail`, plus whether detail was sent, for a
  `details` device); never `at`, or every 10 s tick is a push. A device that turns `details` off gets an update
  without detail at once.
- (review) iOS ends a Live Activity after 8 hours. A `token` registered more than 7 h 30 min ago with counts still
  above zero: send `end`, drop the token, then `start` again (the one-per-run rule does not block this).
- (review) Activity and widget pushes go by `la.on` / `la.widget`, not by `muted` (that is the Notifications switch;
  the other notify* calls skip muted devices, this one must not copy that filter). Push type, topic and priority
  become parameters of `pushAll` (today it hard-codes `apns-push-type: alert` and the bundle id as topic); a dead
  activity token must not reach its `dead` set, which deletes the device.
- (review) Contract: one fixture (`tests/fixtures/`) of the start, update and end payloads, written by the bridge
  test and decoded by an app unit test into `WorkActivityAttributes.ContentState` with a plain `JSONDecoder()`.
  ActivityKit drops an update whose content-state does not decode, with no error anywhere.

The trigger: a 10 s interval in server.mjs, only while push is configured and some device has `la.on`; it computes the
state and calls `notifyActivity`; per-device memory of the last state sent keeps it quiet when nothing changed. One
interval catches every source (hook writes, card expiry, a row going quiet by time) without wiring each store.

Widget refresh: when the counts change, devices with `la.widget` get a background push (`content-available: 1`,
`apns-push-type: background`, priority 5, payload `activity: {...}` without detail unless `details`) at most once per
10 min per device (Apple throttles background pushes; the widget says when it was updated).
(review) The app's Info.plist needs `UIBackgroundModes: [remote-notification]` (project.yml has none today); without
it iOS never hands a background push to the app.

Fallback (push not set up, notifications denied, or iOS < 17.2 and no app open): the app updates the activity and
the widget itself on every status read while it is open (the 5 s status pump), and Settings says "Updates only
while the app is open".

## The app

Swift package (`swift/`, BridgeChat), small and generic:

- `BridgeStatus.activity: BridgeActivity?` (decoded when present; older bridges: nil).
- `BridgePush.onActivity: (@MainActor (BridgeActivity) -> Void)?`, called by `BridgeMonitor.tick` after each status
  read; `BridgePush.registrationExtra: (@MainActor () -> [String: Any]?)?`, merged into the registration body under
  `la` and into the "already posted" key; `BridgePush.registrationChanged()` re-posts at once (a new activity token).
  (review) `la` goes only in `post(_:)`, the live bridge's registration; `register(elsewhere:)` (the other profiles'
  bridges, to-do #329) sends none, and a profile switch re-registers the bridge just left (so its `la` is cleared).
  Two bridges pushing their own counts to one activity would make it flip between them.

App (`app/App`):

- `Shared/` (compiled into the app and the extension): `WorkActivityAttributes` (ContentState: working, waiting,
  detail?, at as epoch seconds; no `Date`, so the bridge's JSON decodes as is), `WorkSnapshot` (the widget's
  data in the App Group's defaults), `WorkLinks` (`roundhouse://lane/<slug>`: agents, chat, todos), `WorkWords` (the
  one place for the words: "3 working", "1 needs you", "Nothing needs you"), and the SwiftUI views for every surface
  (so the app's unit tests can render them).
- `Widgets/` (new app-extension target `RoundhouseWidgets`, bundle id `com.joshcough.nightroll.chat.dev.widgets`):
  the widget bundle: `WorkWidget` (systemSmall, systemMedium, accessoryCircular, accessoryRectangular,
  accessoryInline) and `WorkLiveActivity` (Lock Screen, Dynamic Island compact / minimal / expanded).
  - Taps: Small and the Lock Screen ones open the lane that matters (cards waiting: Chat, where the cards are; else
    Work). Medium has three rows, each a Link: Working → Work, Needs you → Chat, For you → To do.
  - With the switch off: counts and fixed words only.
- `Sources/LiveActivityHost.swift`: takes each `BridgeActivity` (from the status pump or a background push), writes
  the snapshot and reloads widget timelines when it changed, and starts / updates / ends the local activity (start
  only while the app is in front, as iOS requires; pushType `.token`, falling back to none). Watches
  `pushTokenUpdates` and `pushToStartTokenUpdates` (iOS 17.2+) and hands them to `registrationExtra`.
  (review) It also watches `Activity<WorkActivityAttributes>.activityUpdates`: an activity the bridge started by push
  appears only there, and its update token must be registered from it (iOS wakes the app for this). On launch it
  reads `Activity.pushToStartToken` too (the updates sequence does not always repeat the current token).
  (review) At most one activity: on every status read and every `activityUpdates` element it keeps the newest and
  ends the rest, and ends all when both counts are zero (a local start and a push start can race; an orphan from a
  run the bridge could not end is cleaned up here).
  (review) iPhone only, by `UIDevice.current.userInterfaceIdiom == .phone`, checked in LiveActivityHost itself:
  iPadOS 17+ does run Live Activities, so hiding the Settings row alone would leave them on (default on) on the iPad.
- Settings (the board's This device rows, BoardSettingsHost.prefs; iPhone only, where Live Activities exist):
  "Live Activity on the Lock Screen" (on by default) with a status line: "Updates by push, also while the app is
  closed" / "Updates only while the app is open: push is not set up on the Mac" / "... notifications are off" /
  "Off in iPhone Settings"; and "Show names on the Lock Screen" (off by default): "Worker names and what a card asks,
  on the Live Activity and widgets. Off: numbers only." The board lists both under Notifications
  (`notificationKeys` in board Settings.purs).
- `ChatScreen.onOpenURL`: `roundhouse://lane/<slug>` → `ShellRouter.send(.lane)` (only the fixed slugs; `chat` with
  cards open → `.cards`). Widget taps reach the containing app without a registered URL scheme.
- `ChatAppDelegate.application(_:didReceiveRemoteNotification:fetchCompletionHandler:)`: an `activity` payload goes
  to LiveActivityHost.
- Demo mode and the UI-test stub serve `activity` in their status, so the demo shows the Live Activity too.

## Signing and the portal

- Live Activities need no entitlement: `NSSupportsLiveActivities` in the app's Info.plist. Their push uses the same
  APNs key (token auth); Apple's portal has no separate switch for it today. AC6 is a check for the owner, not a
  blocker: if Apple ever asks, it is the Push Notifications capability on the app id, already on.
- The widget extension is a new bundle id and the widget data an App Group (`group.com.joshcough.nightroll.chat.dev`).
  Automatic signing with `-allowProvisioningUpdates` (build-ipad.sh, with the App Store Connect key) registers both.
  If it cannot, the owner adds them in the portal: Identifiers > App IDs > `com.joshcough.nightroll.chat.dev.widgets`,
  and App Groups > `group.com.joshcough.nightroll.chat.dev` on both ids.
- (review) `Shared/` goes in the `ChatApp` template's sources, so `RoundhouseChatProd` compiles it too (LiveActivityHost
  in `Sources` is built into both apps); only the embed, the App Group and `RHWidgets` are dev-only. The extension
  gets the app's MARKETING_VERSION and CURRENT_PROJECT_VERSION. Update `tests/app-project.test.mjs` for the new
  folders.
- Only the dev app (`RoundhouseChat`, the one on the iPhone) embeds the extension in this change. The TestFlight app
  (`RoundhouseChatProd`) is untouched so its archive cannot break on a new id; LiveActivityHost does nothing when the
  bundle has no extension (Info key `RHWidgets`). Turning it on for TestFlight is a follow-up for the owner.
- Without the App Group the widget shows "Open Roundhouse once" and the Live Activity still works.

## Sweep list

- Bridge: `bridge/activity.mjs` (new), `bridge/apns.mjs`, `bridge/server.mjs` (status field, interval, register body).
- Swift package: BridgeStatus, BridgeMonitor, Push, StubBridge, DemoBridge (status `activity`).
- App: project.yml, entitlements, Shared/, Widgets/, LiveActivityHost, BoardSettings, RoundhouseChatApp.
- Board: `notificationKeys` only. Android: no Live Activities; out of scope. Mac app: ActivityKit is iOS only (guarded
  by `#if os(iOS)` / `canImport(ActivityKit)`); iPad: widgets yes, Live Activity row hidden.
- Docs: docs/apns.md (activity pushes), docs/app.md (widgets, Settings), changelog.d/live-activity.md,
  app/changelog.d/live-activity.md.

## Steps

1. Bridge (judgment): activity.mjs + tests (counts, detail gating, the plan table, payload shapes), apns.mjs
   `notifyActivity` + background push against the fake HTTP/2 APNs, server.mjs status field, register `la`, the
   interval. Tests: `node --test tests/activity.test.mjs tests/apns.test.mjs`.
2. Swift package (mechanical): the three hooks and the status field; `swift test --filter` the touched tests.
3. App (judgment, layout): Shared/, Widgets/, LiveActivityHost, Settings rows, URL routing, project.yml.
   Tests: `app/tools/unittest.sh LiveActivityHostTests`, `app/tools/uitest.sh LiveActivityUITests`; rendered PNGs and
   simulator screenshots into `docs/images/live-activity/`.
4. Board: two keys in `notificationKeys`; its spago test for the section split if one exists.

## Questions (each with the default the builder uses)

- Is a paused worker "working"? Default: no (running + waiting only).
- Do for-you to-dos count as "needs you" on the Live Activity? Default: no; they show on the widget as "For you".
- Live Activity on by default? Default: on (it only shows while workers run); names off.
- TestFlight app gets the widget now? Default: no, dev app only until the owner confirms the new ids sign.
