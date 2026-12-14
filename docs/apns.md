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
- **Badge (O5).** Every push carries `aps.badge` = open cards of every kind + ready `for-you` to-dos at send time
  (server.mjs `pushBadge`); `GET /v1/status` answers the same number as `badge`, and BridgeChat sets the icon to it on
  every status poll (`setBadgeCount`), so the icon clears as he answers. An older bridge (no `badge`): asks + cards.
  A device nobody opens (no polls) gets a **badge-only push** (`{aps: {badge}}`, no alert, no sound, no
  `content-available`; priority 5, collapse id `badge`) when a card is decided, answered, gone or expired and when an open
  `for-you` to-do is ticked done or deleted (`apns.notifyBadge`). At most one per device per 30 s: a change inside the
  gap goes out once at its end with the count then; a device whose last number (from any push) is already this one gets
  nothing. The to-do half of the count is cached by todos.json's identity (inode, mtime, size).
- **Your turn (O3).** When the bridge itself moves a `for-you` to-do from blocked to ready (its agent finished, its
  change merged, the to-do it waited on was ticked), it pushes "Your turn" + the row's title (cut to 110) to the devices
  of `NOTE_PUSH_APPS`: `thread-id: todos`, collapse id `todo-<id>`, payload `{aps, todo: <id>}`. Once per row ever
  (`pushedAt` stored on the row, never served). Not for a row added ready, a row unblocked by hand in that request, a
  row that turned ready because his own app or the board (a paired app's `x-nr-app-key` or the board key, never a header alone or the CLI; `bridge/actor.mjs`) ticked or
  deleted the row it waited on in that request, a done row, or any other kind; nothing (and nothing marked) while push is off. A tap opens the To-do panel on that row.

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

Debug/dev builds register with `env: development` and are pushed through `api.sandbox.push.apple.com`;
TestFlight/Release builds use `production`. One key works for both.
