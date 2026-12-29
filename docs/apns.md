# Push for permission cards (APNs)

A new Allow/Deny card is also sent as an Apple Push alert ("Claude needs your OK", the command, minutes left)
to every registered device of the card's app (all devices if the card names no app). One push per card,
collapse-id = card id; nothing on expiry. No key = push is off (log line `APNs: no key — push off` once).

Notes too, for the apps in server.mjs `NOTE_PUSH_APPS` (today only `chat`, Roundhouse): every note for that app
(`--say`, `--done`, a quick answer; never the canned auto acks) goes out as "Claude" + its first line, collapse-id
`note-<id>`, kept by Apple for a day. The app hides the banner while it is in front; a tap opens it.

## Allow / Deny, ranking, badge, Your turn (2026-12-09 plan, O1 / O5 / O3)

- **Allow / Deny on the notification (O1).** A `permission` or `blocked` card's push carries `aps.category: "NR_ASK"`;
  a `question` card gets none (its options need the app). BridgeChat registers the category at launch
  (`BridgePush.enable`): **Allow** (`NR_ALLOW`) is `.authenticationRequired` and never `.foreground`: the phone must be
  unlocked (Face ID / passcode) before it runs, because an Allow runs a command on the Mac. **Deny** (`NR_DENY`) is
  `.destructive` and needs no unlock. Either reads the saved bridge address, `GET /v1/status` for the decision
  listener's `decideUrl`, then the same `BridgeClient.decide` as the in-app card with the same one retry
  (`BridgeMonitor.decideSending`). 409 / 404 / 410 (already decided, expired, gone) say nothing. Any other failure, or no
  decision listener, posts a local notification "Couldn't send: open Roundhouse" whose tap opens the card. The paired
  Apple Watch shows the same two buttons.
- **Ranking (O5).** Card pushes (every kind) are `interruption-level: time-sensitive`, `relevance-score: 1`: they break
  through a Focus. Notes are `active`, `0.5`; "Your turn" is `active`. Time-sensitive needs the app's
  `com.apple.developer.usernotifications.time-sensitive` entitlement; without it iOS treats the push as active.
- **Badge (O5, to-do #2424).** Every push carries `aps.badge` = his unread chat notes in the device's app at send time:
  the app's notes that are not routine, newer than the time the board last saw the chat (bridge/chatread.mjs; the board's
  own count, ChatHelpers `unseen`). The board sends that time with `POST /v1/board/seen {t}` (his board or paired app
  only, actor rule `chat-seen`); the bridge keeps the newest per app in `<state>/chat-read.json`, so reading on any device
  clears it on all. `GET /v1/status` answers the same number as `badge`, and BridgeChat sets the icon to it on every
  status poll (`setBadgeCount`), on the answer to `POST /v1/board/seen` (`{seen, badge}`), and once more as he leaves the
  app (to-do #3120: the next poll is up to two minutes away over the relay, so the number of the opening stayed). When no
  bridge answered in a whole visit the icon is cleared. An older bridge (no `badge`): asks + cards. Cards and to-dos are not on it (the Lock
  Screen still counts them). A device nobody opens (no polls) gets a **badge-only push** (`{aps: {badge}}`, no alert, no
  sound, no `content-available`; priority 5, collapse id `badge`) when the chat is marked seen (`apns.notifyBadge`); a note
  that pushes no alert sends none (#1916), the next push or status poll carries it. At most one per device per 30 s: a change inside the gap goes out once at its end with
  the count then; a device whose last number (from any push) is already this one gets nothing.
- **Your turn (O3).** When the bridge itself moves a `for-you` to-do from blocked to ready (its agent finished, its
  change merged, the to-do it waited on was ticked), it pushes "Your turn" + the row's title (cut to 110) to the devices
  of `NOTE_PUSH_APPS`: `thread-id: todos`, collapse id `todo-<id>`, payload `{aps, todo: <id>}`. Once per row ever
  (`pushedAt` stored on the row, never served). Not for a row added ready, a row unblocked by hand in that request, a
  row that turned ready because his own app or the board (a paired app's `x-nr-app-key` or the board key, never a header alone or the CLI; `bridge/actor.mjs`) ticked or
  deleted the row it waited on in that request, a done row, or any other kind; nothing (and nothing marked) while push is off. A tap opens the To-do panel on that row.

## Live Activity and widgets (story #325)

The numbers (bridge/activity.mjs, one rule): `working` = live worker rows running or waiting (not paused, no jobs);
`waiting` = open, unexpired Allow / Deny and question cards; `forYou` = ready For you to-dos (widget only). `GET
/v1/status` carries them as `activity: {working, waiting, cards, questions, forYou, detail}`; `detail` (the first
card's title, else up to two working labels) is the only text with names in it.

A registration may carry `la: {on, details, widget, start?, token?}`: the app's "Live Activity on the Lock Screen" and
"Show names on the Lock Screen" switches, whether it has the widgets, its push-to-start token and its running
activity's token (hex). Every 10 s (`ACTIVITY_TICK_MS`) the bridge works out each such device's push and sends only
what changed: `update` to `token` (priority 10 when more waits on him, else 5; again every 10 min to move the
`stale-date`, now + 15 min), one `start` per run to `start` when it has no token (alert "Roundhouse" + the counts, no
sound, `attributes-type: WorkActivityAttributes`), `end` (dismissed now) when both counts are zero, and an end plus a
new start after 7 h 30 min (iOS stops an activity at 8 h). Push type `liveactivity`, topic
`<bundleId>.push-type.liveactivity`, the same key. An ended or dead activity token is dropped from devices.json; the
device stays. `detail` goes only to a device that registered `details: true`. A device with `widget: true` also gets
a background push (`content-available: 1`, `activity: {...}`) when the counts change, at most one per 10 min. Muted
devices still get these: the Live Activity switch decides. `tests/fixtures/live-activity.json` is the payload
contract the app's unit test decodes.

## One-time setup (the app's owner)

1. developer.apple.com > Account > Certificates, IDs & Profiles > Keys > "+".
2. Name it "Roundhouse Push", tick **Apple Push Notifications service (APNs)**, Continue, Register.
3. Download the `.p8` (one chance). The page shows the **Key ID** (10 characters, also in the file name).
4. Your **Team ID** is on Account > Membership details (the projects use `DEVELOPMENT_TEAM`; see the report).
5. On the Mac:
   ```
   mkdir -p ~/.roundhouse-bridge/apns
   mv ~/Downloads/AuthKey_<KEYID>.p8 ~/.roundhouse-bridge/apns/
   chmod 600 ~/.roundhouse-bridge/apns/AuthKey_<KEYID>.p8
   echo '{"keyId":"<KEYID>","teamId":"<TEAMID>"}' > ~/.roundhouse-bridge/apns/config.json
   ```
   The key and config are read on every push, so no bridge restart is needed for them. A key Apple refuses
   (`InvalidProviderToken` / `ExpiredProviderToken` in the log) is retried 20 minutes later, or at once after
   `config.json` or the `.p8` is rewritten.
   Restart the bridge once after updating its code: `launchctl kickstart -k gui/$(id -u)/<your launch agent label>`.
6. Install the app builds that carry the Push capability, open the AI panel once, allow notifications.
   The app registers its token with the bridge (`~/.roundhouse-bridge/apns/devices.json`, the 20 most recent
   registrations; dead tokens are dropped after Apple reports them). Every launch registers again, so a wiped
   devices.json refills itself as the apps open. A card's push shows as a banner even while the app is in the
   foreground; tapping it opens the app's AI panel.

A device can be muted without being forgotten (#1475: allowed in iOS, off in the app): a registration with
`muted: true` keeps the device in devices.json but `notifyAsk`/`notifyNote` skip it; the same token registered without
`muted` is pushed to again. BridgeChat sends it from Settings' **Notifications** switch (UserDefaults `bridgePushMuted`,
re-sent with every launch's registration); the line under the switch reads On / Off in this app / Off in iPhone Settings
(with an Open Settings button) / Not set up on the Mac (the register reply's `push: false`).

**Profiles (to-do #329, #337).** A registration may also carry `profile` (the app's id for this bridge), `label` (its
name, at most 40 characters) and `road` (`relay` or `direct`); a registration that arrives through the phone relay is
`road: relay` whatever it says. Every push to such a device carries `profile` beside `aps` and the label as
`aps.alert.subtitle`; a card for a `relay` device carries category `NR_ASK_APP` (Allow / Deny open the app, where the
approve key signs behind Face ID) instead of `NR_ASK`. `forget: true` drops the token. A device registered without these
gets its pushes exactly as before. See [phone-approvals.md](phone-approvals.md#several-profiles-to-do-329).

**Registered with Apple only while the live Mac can push (to-do #3677).** A Mac the app no longer knows may keep the
device's push address and go on pushing with its own number, and the app has no way to tell it. So `GET /v1/status`
answers `push: true|false` (the key and `config.json` are there), and the app follows the live Mac's word:

- `false`: `unregisterForRemoteNotifications()`, once a visit and once a background wake. By Apple's page it then delivers no remote notification to the app from
  any Mac: no alert, no number, no background wake for the widgets. That also holds for another Mac in Settings ›
  Profiles while this one is live; its pushes start again when a Mac with a key is live.
- `true`: registered. If it was not, the bridge is told the address again, also when it is the same one, so a key put in
  later works from the next status read on.
- No answer (Mac asleep, no network) changes nothing. The answer of a Mac that is no longer the live one is ignored.
- An older bridge without the field: its answer to the registration (`push`) counts, kept for the next launch
  (`bridgePushCan`). One that says neither counts as able to push, as before.

Not touched, since none of it comes through that registration: the notification permission (still asked), the number the
app sets itself, the app's own local notifications, the background refresh of the icon, and a Live Activity the app
starts and updates. Live Activity pushes use ActivityKit's own tokens; Apple's documentation does not say whether
unregistering stops them, so do not rely on it either way (a Mac without a key sends none).

As the app comes to the front, once a visit, it removes delivered notifications that carry a number and name no profile
it knows. Those of every Mac in Profiles stay.

**The app's own number comes back by itself (to-do #3829).** Unregistering did not end the numbers on one phone. A new
registration is no way out (Apple names a restore, a new device and a reinstalled system as what brings a new address),
a notification service extension sees only alerts sent with `mutable-content`, and without the `.badge` permission the
app's own number is gone too. So once an unknown Mac's number was seen (a delivered notification, or an icon the app did
not set) and while the live Mac cannot push, the app keeps one local notification waiting that holds only its last
number and repeats every 60 seconds, the shortest iOS takes: no words, no sound, delivered by iOS with the app closed.
It ends when the live Mac can push, or 14 days after the last sighting. The bridge's `icon` log line says `registered
with Apple: yes|no`, when the app last unregistered, whether another Mac's number came after that, and the number held.

Debug/dev builds register with `env: development` and are pushed through `api.sandbox.push.apple.com`;
TestFlight/Release builds use `production`. One key works for both.

## Work cards (story #392)

One push when a card in Work finishes (`bridge/cards.mjs`: the board's grouping rule, `cardChanges`; `apns.notifyCard`): title
"Work finished", "Work failed" or "Needs you", body the card's title; collapse id `card-<key>`, so a card that restarts and
finishes again replaces its banner. Helpers and jobs never push on their own. The switch is the bridge setting
`pushWorkDone` ("Push when work finishes", on by default; `--push-work-done on|off`, `BRIDGE_PUSH_WORK_DONE`).
