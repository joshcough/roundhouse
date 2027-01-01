# Phone approvals through a relay

(The board and the app say "device": an iPhone or an iPad pairs the same way. Flags, routes and files keep their
`phone` names.)

This is for a Mac that cannot run Tailscale (for example, because it is already on another VPN), so the phone cannot
reach the bridge directly. The bridge and the Roundhouse app each talk **out** to a relay on the internet. Nothing on
the Mac listens on the internet. Every message is end-to-end encrypted, and the relay is not trusted. The design, and
the security review that shaped it: [plans/2026-12-13-phone-approvals.md](plans/2026-12-13-phone-approvals.md).

## Off by default

It is off unless you turn it on. While it is off, the bridge makes no request to any relay, creates no key, does not
read an old pairing, and the board's Settings say phone approvals are off.

- **On:** in the board's Settings (the gear), under **Bridge**, tick **Approve Claude's requests from your iPhone or iPad** and press **Restart bridge**. (Or
  start the bridge with `--phone-relay on`, or set `BRIDGE_PHONE_RELAY=on` in its launch agent's environment, and
  restart it.)
- **Off:** untick it there and restart. Any value other than 1/on/true/yes is off. An old pairing stays on disk but is
  not read. To remove one, use its **Forget** button on the board, or delete `<state>/phone-relay/` to remove them all.
- **Relay:** `https://ntfy.sh` by default (no account needed). **Relay address** under Bridge (or `--phone-relay-url`,
  or `BRIDGE_PHONE_RELAY_URL`) points it at any ntfy-compatible server, for example one you host. It must be `https://`.

## Pairing

1. On the Mac, open the board, press the gear (Settings, top right, left of **?**) and under **Devices** press **Pair a device**. It shows a QR code for 5 minutes.
2. In the Roundhouse app, open Device approvals and scan the code. The iPhone or iPad shows an 8-character code.
3. The Mac shows its own dialog. Type the phone's code there. Only an exact match pairs.

The board then says "Paired with <device> (code ...)". A pairing that goes unused for 30 days stops working.

## Several devices

Pair your iPhone and your iPad (up to 8 devices) the same way: **Pair another device** adds one, and the ones already
paired stay paired. Each device has its own channel (its own key exchange, key, relay topics and pairing id), so one
device never reads another's messages and the bridge answers each device's calls on its own topic.

- **Settings > Devices** on the Mac's board lists each device with its name and code, when the bridge last heard from it,
  and its own **Forget**. The app's Settings (under Bridge) shows the same list, marks "this device", and can forget any
  of them; that asks for Face ID, like a setting change (an `admin` message, op `forget`).
- **Every prompt goes to every paired device.** The first good answer (Face ID) decides it. The other devices are told
  it closed and who answered ("Allowed on iPhone"), and an answer that comes later is only logged (`late` in the
  bridge's card log, with the device's name). Each device's answer is bound to the exact prompt *it* was sent and
  signed by *its* approve key, so one device's answer never counts for another.
- If one device's message cannot reach the relay, the others still get the prompt. A prompt that only the devices can
  decide falls back to the Mac only when none of them got it.
- **The app over the relay** works from each device on its own: each watches the board on its own (`watch` and `changed`
  per device). Each device adds its own requests to the relay's count, and the board shows them added up.
- **A chat message** sent from a device through the relay records the device's name (`via` on the row in
  `<state>/terminal.json`, and "(via iPhone)" in the bridge's log).
- **Pairing the same device again** (for example after reinstalling the app) replaces its old entry: the app sends the
  old pairing id (`replaces`), and the bridge drops that one. An older app does not, so its old entry stays until you
  forget it or it goes unused for 30 days. At 8 devices, pairing another forgets the one used longest ago.
- **The pairing file** keeps the list: `<state>/phone-relay/pairing.json` is `{v: 2, devices: [...]}`. A single-device
  file from before is read as a list of one and rewritten in the new form when the bridge starts, so a paired device stays
  paired. The first device's fields stay at the top level too, so a bridge from before this change still reads that one.

## Using it

A worker's permission prompt (and an auto-mode refusal card) appears in the app's Device approvals list. Allow asks for
Face ID. You have 5 minutes to answer a prompt. If its text is too long to show in full on the phone, you can only deny
it there; allow it on the Mac instead. If the relay cannot be reached, or the phone does not answer in time, the Mac
handles the prompt its usual way: a worker's prompt goes back to the terminal, and the main session's prompt is denied.
Nothing is ever allowed automatically.

## Threat model

| Who | Can | Cannot |
|---|---|---|
| The relay, or anyone who learns a topic name | See encrypted messages, their size and timing, and the IP addresses of the Mac and the phone. Drop or delay messages, or flood a topic: phone approvals then stop working and prompts fall back to the Mac. | Read a prompt. Forge a prompt or an answer. Replay or reflect one. Turn a dropped message into an Allow. |
| Someone who saw the pairing QR code (a screenshot, a screen share) | Try to pair their own phone while the code is valid. They would also need you to type *their* phone's code into your Mac's dialog. If a second phone answers the same code, the pairing is cancelled. | Read anything after you have paired. The channel key comes from a key exchange, not from the QR code. |
| A program on the Mac running as you, including Claude with an unrestricted shell | Read the channel key from `<state>/phone-relay/pairing.json`, read prompts, and send fake prompts to the phone. | Approve anything. Approvals are signed by a key in the phone's Secure Enclave behind Face ID, and each answer is bound to the exact text the bridge sent. Rewriting the pairing file and restarting the bridge takes the same access as editing the bridge's own code. The board shows the paired phone's name and code, so a swap is visible. |
| A thief with your unlocked phone | See the prompts. | Approve. Every Allow or Deny needs Face ID or Touch ID, with the faces enrolled at pairing. Enrolling a new face voids the key. To remove the phone, use its **Forget** on the board, or on another paired device (Face ID there). |
| An outage of the relay | Stop phone approvals. | Approve anything. Prompts stay on the Mac. |

Time Machine backs up `pairing.json` like any other file in your home folder. To leave it out, run
`tmutil addexclusion <state>/phone-relay`.

## The app over the relay

With this on, the whole Roundhouse app works through the relay: chat (send and receive), notes, to-dos, answers to
question cards, and phone approvals. No Tailscale, no LAN. It is off unless both of these are on:

- **On the Mac:** **Approve Claude's requests from your iPhone or iPad** and **Use chat, to-dos and notes away from home** ticked under Bridge in the board's Settings (or
  `--phone-relay on` **and** `--phone-relay-board on`, or `BRIDGE_PHONE_RELAY=on` and `BRIDGE_PHONE_RELAY_BOARD=on` in
  its launch agent's environment). Then restart the bridge.
  `--phone-relay-board` alone does nothing.
- **On the phone:** pair (above), then in the app open Settings, Connection (or **Device relay** on the "This bridge does not
  serve the app's board" page) and pick the **Road**: **Relay only** (the app no longer
  reads the bridge's address: every board call goes through the relay), **Automatic** (the address while this network
  reaches it, else the relay; the strip says **Via relay** while it is on the relay) or **Address only**. One
  button on the strip shows the cards waiting for Allow / Deny.

What the phone may do this way is exactly what the app's board may do on a direct connection (`APP_BOARD_ROUTES` and the
board's id routes in `bridge/board.mjs`), checked on the phone, again by the bridge (`rpcCheck` in
`bridge/phonerelay.mjs`), and a third time by the bridge's app-board gate, which runs every call with the board's
narrowing and caps. These calls are signed by the phone's device key only (no Face ID), so **Allow / Deny, pairing and
Forget are never among them**: a card's decision still needs the approve key and Face ID (Device approvals), and so
does forgetting a device from the app (an `admin` message, below). The
phone's calls count against the same per-minute caps as the board's (for example chat sends, 20 pictures a minute), and
the bridge takes at most 240 relay calls a minute and runs 8 at a time; the next 32 wait their turn (a picture whose
pieces have all come goes first), and a call past those is answered "slow down", never dropped.

How it moves: the phone sends `rpc {rid, method, path, app, body, etag}`; the bridge answers `rpc-reply` in pieces under
3 KB (the answer compressed with raw DEFLATE). A read sends the etag of the copy the phone holds, and the bridge answers
"same" when nothing changed. On your own relay both ends hold a WebSocket open on the topic they read, so nothing is
polled: a message reaches the other end as soon as it is posted. The phone sends `watch` (again every 4 minutes while
the board is on its screen); while it watches, the bridge reads the board's paths itself every 2 s, on the Mac, and when
any changed it sends one `changed {paths}` (at most one every 5 s). The phone answers the board's reads from its copy
until `changed` names that path, or the phone sends something itself, so a board that is open but quiet costs nothing.
Two apps on one pairing each have a watch of their own (the pairing and the app name it), so both hear what changed.
If a socket cannot be opened (ntfy.sh, or a relay deployed before this), both ends poll as before: the bridge every
second while the phone is active (every 6 s on ntfy.sh), else every 5 s (15 s on ntfy.sh).

A call too big for one message (a picture, a long chat message) goes in pieces: first the call itself with the body's
size, sha256 and type (`rpc {rid, method, path, app, parts, size, sha, type}`), then `rpc-part {rid, i, data}` pieces of
the body under 3 KB each. Every piece is its own envelope, signed by the device key. The bridge runs the call only when
every piece has come and the joined bytes match the size and sha256 (a bad, changed or foreign piece drops the call and
the phone is told; a missing one lets it go after 3 minutes), at most 2 at a time, and then through the same route and
checks as the board's own upload (`POST /v1/shot`: a PNG or JPEG, 20 a minute). A picture is at most 1 MB through the
relay (the app shrinks a bigger one to a JPEG first); a long message at most the board's 64 KB.

Pictures come back the same way. An answer takes at most 96 pieces (about 170 KB compressed), except a picture's
(`GET /v1/shots/<name>`, `GET /v1/images/<id>`), which may take up to 240 (about 430 KB). Every piece of such a long
answer carries the whole answer's size and sha256, and the phone shows the picture only when the joined bytes match. The
bridge sends one long answer at a time, so it stays well under the relay's 600 messages a minute and 300 kept messages
per topic. The app asks for `?thumb=1`: the bridge answers a JPEG at most 1024 pixels on the long edge (made once with
`sips` into `<state>/thumbs`; without `sips` it answers the picture itself). A typical screenshot then takes about 60
pieces instead of 200. A picture still too big is answered 413 ("too large to send through the relay"), never cut off.

**Versions and restarts** (to-do #333). The app says its relay protocol on every call (`pv`; `PROTOCOL` in
`bridge/phonerelay.mjs`), and the bridge answers each call with what that version reads and puts its own on every piece.
Protocol 1 is the app of f0545b47 and before (at most 96 pieces an answer; it sends no `pv`), protocol 2 adds the long
picture answers above. An app one version behind therefore still works: it gets "too large: update the app" for a big
picture instead of 240 pieces it cannot read (which once filled the relay's 600 messages a minute and turned every other
answer into "Bridge not answering"). A version the bridge no longer speaks is answered 426 `update-app`, and an answer
in a protocol newer than the app reads makes the app say **Update the app** at once; neither is ever a silent timeout.
The bridge paces a long answer (it waits while it has posted 480 messages to the phone's topic in the last minute, so
short answers always have room), never holds one of its 8 call slots for it, keeps at most 4 waiting and drops one the
phone stopped waiting for; a relay "slow down" (429) is retried after 1, 2 and 4 s. Across a restart the bridge keeps its
place on the phone's topic in `<state>/phone-relay/resume.json` (the last message it handled, the relay ids of the last
500 and the envelope ids of the last 10 minutes; a call that changes something is written down before it runs), so a
chat message is never sent twice and the relay's backlog is passed over quietly. On the phone, a call that times out
while its listener says it is open closes that listener and opens it again at once (a socket that died without a word).
Every phone message the bridge drops or cannot read is logged with its reason, at most once per 10 s per reason with a
count of the rest; the log also names the app's protocol when it changes.

**Away from the Mac** (to-do #402). On 2026-12-14 the app did not connect for three hours while he was out, from cellular,
even after a relaunch: the Mac had gone to idle sleep ten minutes after he left (the bridge kept it awake only while work
ran), so nothing could answer from any network. Now:

- **The Mac stays awake while a device is paired to use the app through the relay** (the board's relay switch on): one
  reason for the bridge's `caffeinate -i -s` (bridge/awake.mjs), and keeping the Mac awake is on by default whenever that
  switch is, whatever the profile. `--awake off` (or `BRIDGE_AWAKE=off`) still turns it off. A closed laptop on battery
  sleeps anyway; on power it stays reachable.
- **A socket that dies without a word is found.** Both ends ping their relay socket (the bridge every 45 s, the app every
  20 s; Cloudflare answers "pong" itself, without waking the topic, so it costs nothing) and close one that heard nothing
  15 s (bridge) or 8 s (app) after a ping, then open a new one and poll meanwhile. The bridge also pings every socket at
  once when it sees the Mac slept (a timer tick 30 s late). The app replaces its socket at once when the network changes
  (Wi-Fi to cellular, NWPathMonitor) and pings it when the app comes back to the front. The pong is no longer logged as
  "could not be read: not JSON" (that was the 3 lines every 45 s, one per paired device).
- **The app says which road failed.** The strip under the board shows "Connecting to your Mac again…" while a new socket is
  on its way, "Your Mac can't be reached from here: <why, and what to do> (<host>: <DNS / TLS / refused / its answer>)" when a post fails, and
  "The relay answers, but the Mac does not: it may be asleep or off, or its bridge stopped" when a call was taken by the
  relay and never answered. Other apps show the same line under their relay profile (BridgeConnectionView).
- **Nothing old is run late.** Every envelope is signed as it is sent (a "slow down" retry resends within seconds), and a
  message older than 2 minutes is still refused, so a chat message he sent while the Mac slept never runs hours later. The
  bridge's log now says how old it was ("sent 37 min ago: this Mac was asleep or the bridge was off then").

### The app's own calls (to-do #305)

Besides the board, the app makes a few calls of its own; with the relay on they go through it too, and nothing goes to
the bridge's address (`NativeRelay` in BridgeChat: every `BridgeClient` call asks it first, checks the route, and a call
that may not go is answered 403 on the phone and sent nowhere):

- **Allow / Deny cards.** The cards sheet (the board's "Allow or deny in the app", a card's push tap) shows Phone
  approvals' prompts: Allow / Deny is signed by the approve key behind Face ID. The bridge's own card buttons decide on
  the decision listener (`decideUrl`), which the relay cannot reach, so they are not shown.
- **One place per card** (to-do #3071; BridgeChat `CardRoad`). The strip's one button, the card in Chat and the cards
  sheet lead to the same place, and count a card once: on the relay, Device approvals; on the Mac's address, the bridge's
  own cards when it names a `decideUrl`, else Device approvals on a paired device. A device with neither offers no Allow
  or Retry: the card says what was stopped, where it can be answered, and Leave it puts it away on that device only.
- **A card the phone cannot allow** (to-do #4150). The status says for each card sent to a phone what it can do there:
  `phone: {cut, until}`. `cut`: the whole text did not fit one prompt, so the phone may only deny it; `until`: the end of
  its 5 minutes on the phone. On a device that answers in Device approvals the card then shows no Allow: it says that it
  is too long to read there, or that the time is over, and that the Mac can allow it. A cut card keeps Deny (in the
  sheet, signed), a late one has Leave it only. The strip and the board's header count only the cards that can be
  allowed there, else they say "1 card for the Mac". The words change nothing in who may approve: the bridge refuses an
  Allow of a cut prompt whatever the phone shows.
- **Question cards** are answered on the board, as on a direct connection (`POST /v1/asks/<id>`, never a decision).
- **Dictation.** Apple's words show while he speaks, as always; the Mac's Whisper pass works too: the probe
  (`GET /v1/jobs`), the person's own words (`GET /v1/transcribe/words`), the clip (`POST /v1/transcribe`, in pieces like a picture, type `application/x-nr-dictation`, at most
  1 MB, about 4 minutes; the bridge gives it 120 s) and the "sent" note. Uploading takes about 0.3 s per 1.8 KB piece, so the
  app waits 10 s + 0.8 s per second of speech (at most 120 s) before it keeps Apple's words.
- **Push registration** (`POST /v1/apns/register`), so the bridge's pushes reach the phone (next section).
- **The status read** behind push registration and the badge, every 2 minutes (each read is relay messages).

These native routes (`APP_NATIVE_RELAY_ROUTES` in `bridge/board.mjs`, the Swift copy in `NativeRelay.swift`) are open
only to the paired phone's rpc: the bridge's app-board gate takes them only with its own `x-nr-rpc` secret, so the
board's page never reaches them. Everything else the BridgeChat package can call (a session's Clear and compact, the
Agents and Changes panels, notices) is named in `APP_NATIVE_DIRECT_ONLY` with why: none of it is in the
Roundhouse app. `tests/relay-parity.test.mjs` reads every `/v1/...` in the Swift code and fails on any call that is in
neither list, and on any file but a named few that opens its own URLSession.

**The app's key for the direct road (to-do #3653).** On the Mac's own address a tap counts as its owner's only with the
app's key (`bridge/actor.mjs`). `POST /v1/app-key` with `{device, name}` over the relay gives a paired app that key with
no window on the Mac: the call is signed by the phone's device key and its taps count already, so the key allows nothing
new. It names the pairing and ends when the phone is forgotten; a paired browser gets none; the same request at the
bridge's address is refused. When the Mac's address changes the app keeps its key, but first the new address must prove it
is that Mac: `GET /v1/app-key/proof?nonce=` answers with an HMAC made from the hash the bridge keeps of that key, the
device, the address that was called and the question. The app's request holds no key and no token. The bridge signs only
for the address the call arrived at, so somebody at another address cannot pass on the real Mac's answer. What this does
not stop: somebody who takes over the Mac's own address on the network, as for every call over plain http.

### Every app over the relay (to-do #349)

The other apps built on BridgeChat use the same relay with their own pairing: `AppRelay` (BridgeChat) holds the app's
PhoneLink (its own Keychain entry, so each app on a device is its own paired device) and its profiles, `AppRelay.install()`
at launch puts every `BridgeClient` call on the live profile's road, and `BridgeConnectionView` is the one settings block
every app shows: the Macs, **Add a Mac** → **Scan its code** or **Type its address**, for a paired
profile its **Road** and the road in use now, and for a relay profile its pairing line and the scan sheet. (Roundhouse
itself shows the board's Settings instead: a card per profile with its address and its relay, and one sheet to add or
edit one.) Their native
chat window goes through the relay too:

- **A chat turn** (`POST /v1/chat/completions`). The relay carries no stream, so through it the bridge answers at once,
  202 `{job}`, and the app reads `GET /v1/jobs/<id>` every 1.5 s until the job ends, showing the new text as it comes
  and running the tool calls at the end, as on the streamed road. The chat's session key and job id ride the call as the
  rpc's `song` and `job` fields (the bridge's own `x-nr-song` / `x-nr-job` rules; only a chat turn may carry them), and
  its JSON (the whole conversation and the tool list) may be up to 1 MB, in pieces.
- **Stop** (`DELETE /v1/jobs/<id>`, to-do #369): a DELETE the relay carries, with no body. The Mac's job ends too,
  as on the direct road, which asks for nothing more than the token either.
- **A chat's usage line** (`GET /v1/sessions/<key>`, to-do #369): the session key path-escaped, one segment. Clear
  (`DELETE /v1/sessions/<key>`) and Compact stay direct-only.
- **The model list** (`GET /v1/models`), **the Worker inbox** (`GET /v1/inbox`) and **the Front Desk's window**
  (`GET /v1/desk`).
- **Write part** (`/v1/parts`, to-do #443; optional, docs/parts.md): the writers' list, a job's start (its JSON in
  pieces, up to 256 KB), reads, cancel (`DELETE /v1/parts/<id>`, no body) and the kept take. The token alone, as on the
  direct road. A web app gets the same through `board/src/Bridge/AppRelay.js`.

### The automatic road (to-do #477)

A profile may hold both an address and a relay pairing. Its **Road** is **Automatic**, **Address only** or **Relay
only**; a profile with no choice saved is automatic when it is paired and its address is its own (a direct profile with
a pairing, or a relay profile with an address typed in), and keeps its one road otherwise (an unpaired profile, or a
relay profile on the app's built-in address, which may be another Mac). Automatic takes the address while this network
reaches it, else the relay, the same way in every app: `swift/Sources/BridgeChat/BridgeRoad.swift` for the native apps
(`BridgeClient` and the Roundhouse app's board, `BoardRelay`) and `createRoads` in `board/src/Bridge/AppRelay.js` for a
web app.

- Nothing known (the first call, a new address, a changed network) costs one status probe (`GET /v1/status`, 3 s
  native, 4 s web) before the call. The answer is kept 60 s; a stale answer is used at once and probed again behind it.
- A call that fails on the address marks it down, so the next calls take the relay. A read, or a chat turn (the bridge
  keys it by its `x-nr-job`, so a second send is the same turn), goes again through the relay at once; any other send
  is not sent twice (its caller checks whether it arrived).
- The native apps watch the network (`NWPathMonitor`): Wi-Fi to cellular, or another Wi-Fi, forgets the answer and
  probes again.
- The road in use is shown: under **Road** in `BridgeConnectionView` and the Roundhouse relay sheet, and as **Via relay**
  on the Roundhouse strip.

Tested in `swift/Tests/BridgeChatTests/BridgeRoadTests.swift` and `tests/app-roads.test.mjs`.

### Push notifications on the relay

Push needs nothing to reach the bridge: the bridge sends to Apple (APNs) itself, outbound, with the key from
[apns.md](apns.md). Only the phone's registration (its device token) has to reach the bridge, and it now goes through
the relay. So with push set up on the Mac, cards and notes arrive as pushes while the app is closed, no Tailscale, no
new key.

**Allow / Deny on the notification itself** (to-do #337). A device that registered through the relay (the bridge sees
its registration arrive as an rpc, or the app says `road: "relay"`) gets its cards with category `NR_ASK_APP` instead of
`NR_ASK`. The answer must be signed by the approve key, a Secure Enclave key that needs Face ID for every signature;
iOS shows Face ID only to an app in front, so a button that runs in the background cannot sign it. So both of
`NR_ASK_APP`'s buttons open the app (Allow also asks for the device to be unlocked first): the app comes up on that card's
profile, opens the cards sheet on that card and starts the answer you pressed at once, so Face ID is the only step left.
If the card has not come through the relay within 15 s, the sheet says it was already answered or expired; a card whose
text was cut for the phone comes without the two buttons and says that the Mac can allow it (to-do #4150; they exist only
as a pair): a tap opens the cards sheet, where it can be denied. A device that reaches the bridge directly keeps `NR_ASK`, decided
in the background on the decision listener, as before. Nothing about what may approve changes: every answer is still
signed by the approve key behind Face ID and bound to the exact prompt the device received.

What is not proved on a device yet: iOS starting the app in front from a button with `.foreground` while the phone is
locked, and Face ID showing straight after; the simulator has no push and no Secure Enclave.

Options looked at and left:

- **The relay Worker sending a content-free APNs push** ("something waits"). It would need an APNs key (.p8) stored as
  a Worker secret: a new key from the app's owner, and the relay would then be trusted with it. Not needed while the
  bridge pushes itself; worth it only for a Mac without an APNs key.
- **Local notifications from the held-open socket while the app is in the background.** iOS suspends a backgrounded
  app within seconds and closes its sockets; no background mode keeps a WebSocket open for this. It cannot work.
- **Allow signed in the background.** The approve key needs Face ID for every signature (`biometryCurrentSet`), which a
  background button cannot show. A second key usable after unlock alone would make "unlocked phone" enough to approve,
  which the threat model above rules out (a thief with your unlocked phone cannot approve), so the buttons open the app.
- **A Notification Service Extension** to add the profile's name on the phone: a new target and bundle id. The bridge
  puts the name on the push instead (next section).

### Several profiles (to-do #329)

With more than one profile (Settings › Profiles), every profile's bridge keeps pushing to the device: switching profiles
does not unregister the one you leave. Each registration names its profile (`profile`, the app's id for it) and `label`
(its name), and the bridge puts the name on every push to that device as the alert's subtitle ("Work") and the id beside
`aps`. A tap on a push from a profile that is not live makes that profile live first, then opens what the push is about;
Allow / Deny from a direct profile that is not live goes straight to that profile's address, never through the live
profile's relay. A note from the live profile is hidden while the app is in front (the chat shows it); a note from
another profile shows.

Each profile has its own **Notifications** switch in Settings › Profiles (on by default). Off registers the device with
that bridge as `muted` (kept, never pushed to); on registers it again. For a profile that is not live, the app tells its
bridge at once on that profile's own road (its address, or a one-off channel over its own relay pairing, held in memory
and closed after the call); if that bridge cannot be reached, Settings says so and it hears it the next time the profile
is live. Renaming a profile re-registers it with the new name; deleting one sends `forget: true`, which drops the device
from that bridge's list. The app's own Notifications switch (This device) still mutes every profile.

The icon's badge is the count the live profile's bridge last gave: badges are per bridge, and the bridges do not add up
their counts.

**It needs your own relay** (next section). ntfy.sh allows about one request per 5 seconds per address, which is fine
for approvals and far too slow for the board: with the relay left at ntfy.sh, the bridge ignores `--phone-relay-board`
and says so in its log, so the board's traffic can never starve the approvals.

## A browser board on another bridge (to-do #351)

A board open in a browser can use another bridge, the same way the app does: **Settings › Connection › Add profile**.
The browser uses the app's own code path: Settings' profile messages go to a shell in the page
(`board/src/Bridge/Link.js`), and while a remote profile is live, every board call is a signed `rpc` through the channel,
checked first against the app's route list (`BoardRelay.refusal`, ported; held to `tests/fixtures/parity/app-board-routes.json`).

- **Pair.** On the other Mac's board: Settings › Connection › Devices › **Pair a device**. Under the QR code is the same code as
  text, with **Copy**. In the browser, choose **Relay (paste its code)** (a name and the pairing text) or **Direct
  address** (a name, that bridge's address, for example `http://127.0.0.1:8788` for another bridge on this Mac, and the
  pairing text). The browser shows its 8-character code, and that Mac's dialog asks for it ("A browser named …").
  Only an exact match pairs. Then press **Use**. Switching reloads the page, as it does in the app.
- **What the other bridge needs.** It needs **Approve Claude's requests from your iPhone or iPad** and **Use chat, to-dos and notes away
  from home** on (the same two switches as the app over the relay). A relay profile also needs your own relay (on ntfy.sh
  the board's traffic is refused, as for the app). Redeploy `relay/` so the relay answers browsers (CORS). Until you do,
  the browser still works: it posts without reading the answer and hears replies on the WebSocket.
- **Direct address.** The other bridge serves its own small relay at `<address>/relay/` (`bridge/localrelay.mjs`, in
  memory), only for the pairing open on its board and the browsers paired through it. Every other topic is 404.
  Messages are sealed and signed exactly as through the relay, so the address can be any network, and the relay
  setting can stay ntfy.sh. The rule that only this Mac's own page gets the board key is unchanged: a page from
  another origin never gets the key.
- **What a browser can do:** exactly what the app's board can (read the board, chat, send pictures, tick to-dos,
  answer question cards, read the bridge's settings). **What it cannot do:** approve. It keeps no approve key: the pair
  message's approve key signs that message and is dropped. The bridge marks the device `kind: "browser"`, sends it no
  prompts, and refuses any approve signature from it, so Allow/Deny, settings, restart and Forget never come from a
  browser. A WebAuthn key could do this later, but WebAuthn does not work on the board's IP-literal origin
  (`http://127.0.0.1:<port>`).
- **Keys** are kept in IndexedDB on the board's origin as non-extractable `CryptoKey`s: the device key and the channel
  key. localStorage holds only which profile is live and its origin, which is not secret.
- **CSP.** A remote profile's page is loaded as `/board/?link=<origin>`. The bridge adds exactly that origin (http or
  https, scheme, host and port only) and its ws/wss twin to `connect-src`. Without `?link`, nothing changes.
- **Remove.** **Delete** in the browser forgets the keys there. To end the pairing on the other Mac too, use **Forget**
  on that device in its board's Settings › Connection › Devices, where a browser is marked "browser".

### A web app over the relay

A web app that calls its bridge with `fetch` (a chat page, a tool's own AI panel) can take the same road without the
board: vendor `board/src/Bridge/Link.js` and `board/src/Bridge/AppRelay.js`, pair with `pair()` exactly as above (a
browser device, no approve key), and hand the calls under the bridge's address to `relayFetch(createLink(profile),
{base, app})`. It is the JS twin of `NativeRelay.swift`: the same route check (`appRefusal`: the board's routes and the
app's native ones, `tests/fixtures/parity/app-native-routes.json`; anything else is answered 403 in the page and sent
nowhere), and a chat turn goes as the bridge wants it through the relay (202 with its job, then the job read every
1.5 s) but comes back to the caller as the SSE stream the direct road sends, so the app's streaming code is unchanged.
The chat turn's `x-nr-song` and `x-nr-job` ride in the rpc as fields (`rpc(..., fields)`). Tested in
`tests/app-relay.test.mjs`. To pick the road per call (the address at home, the relay away), hand the calls to
`createRoads({direct, relay, mode, probeUrl})` instead (above, "The automatic road").

| Who | Can | Cannot |
|---|---|---|
| A web page anywhere | Post sealed garbage to an open `/relay/` topic (dropped and logged, within the relay's caps: 4 KB a message, 600 a minute) | Read the browser's keys (another origin), reach a board route, approve |
| A script on the board's own origin | Make board calls with the stored device key | Export the keys; approve anything |
| Someone who saw the pairing text | Try to pair within 5 minutes | Finish without the code typed at that Mac; a second answer cancels the pairing |

## Bridge settings from the board or the app

The board's Settings (the gear) has a **Bridge** section, and the app's Settings has the same: **Approve Claude's
requests from your iPhone or iPad** (`--phone-relay`), **Use chat, to-dos and notes away from home**
(`--phone-relay-board`), **Relay address** (`--phone-relay-url`), **Show new agents and jobs after**
(`BRIDGE_AGENT_SHOW_AFTER_S`; At once, 5, 10, 30 or 60 s, default 10: how long a new
automatic agent or background job stays off the board, so quick ones don't flash by) and **Approve requests on this
board (a Mac pop-up double-checks each one)** (`--mac-confirm`), each with one grey line of what it does, the rest of the bridge's settings
read-only, and **Restart bridge**. The words (label and help line) come from the bridge (`BRIDGE_SETTINGS` in
`bridge/settings.mjs`), so the board and the app always say the same. What they save goes to `<state>/settings.json`
(mode 0600; `bridge/settings.mjs`).

- **Where a value comes from**, first match wins (shown per setting under "The rest", not on each row): a flag on the
  bridge's command line (the board shows it locked: change it there), then `<state>/settings.json`, then the launch agent's environment (`BRIDGE_PHONE_RELAY` and the others,
  as before), then the default (off; ntfy.sh). Turning a switch off in Settings therefore beats `=on` in the launch
  agent. Clearing the relay server takes it out of the file, so the launch agent's value (or ntfy.sh) applies again.
- **When it applies:** Mac-confirm and Show new agents and jobs after at once. The relay's three settings are read when the bridge starts, so a saved change shows
  **Restart needed** (and **Restart bridge** lights up) until you press it; with nothing waiting there are no restart
  words at all.
- **Restart bridge** answers first, then the bridge exits (code 75) and its launch agent (`KeepAlive`) starts it again;
  the board says "Restarting…" and reconnects by itself. A bridge not run by a launch agent (started in a Terminal)
  refuses, since nothing would start it again. `BRIDGE_SUPERVISED=1` or `0` overrides that check for another supervisor.
- **Who may change them:** the Mac's keyed board (the same rule as **Pair a device**), and the paired phone with Face ID.
  The app's board over the relay can read them but never change them: a change or a restart from the phone is its own
  message (`admin`), signed by the phone's approve key behind Face ID, exactly as an Allow, and refused when signed by
  the device key alone, replayed or stale (`adminCheck` in `bridge/phonerelay.mjs`). A board call (`rpc`) to save or
  restart is refused, with a test for each.
- **Turning the relay off from the phone** cannot cut off its own answer: the change is saved and answered over the
  relay, and takes effect only at the next restart, which itself happens only after its answer is sent. The app asks
  first, since after that restart only the Mac can turn the relay back on.
- **No extra Mac dialog** for a change from the phone: Face ID already guards Allow, which can do far more than these
  settings, and the point is to manage the bridge without going to the Mac. Every change is logged in the bridge's
  log and in `<state>/asks.jsonl` (`settings`, `restart`), with whether it came from the board or the phone.

## Your own relay (Cloudflare, free)

`relay/` is a tiny Cloudflare Worker that speaks the same API as ntfy.sh (only the part Roundhouse uses), keeps each
topic in a Durable Object for at most 12 hours, and only takes the channel's own topic names. It cannot read anything:
messages are sealed end to end. You need a free Cloudflare account; the free plan's 100,000 requests a day are plenty
(next section).

1. Make a free account at <https://dash.cloudflare.com/sign-up> and confirm your email.
2. On the Mac, in a checkout of Roundhouse:
   ```sh
   cd relay
   npx wrangler@latest login      # opens the browser: allow Wrangler
   npx wrangler@latest deploy     # prints https://roundhouse-relay.<your-subdomain>.workers.dev
   ```
   The first deploy may ask you to pick a workers.dev subdomain: any name works.
3. Check it: `curl https://roundhouse-relay.<your-subdomain>.workers.dev/` answers "Roundhouse relay: ...".
4. Point the bridge at it: **Relay address** under Bridge in the board's Settings (or `--phone-relay-url
   https://roundhouse-relay.<your-subdomain>.workers.dev`, or `BRIDGE_PHONE_RELAY_URL=...` in the launch agent's
   environment), then **Restart bridge**.
5. Pair each device again (its **Forget** in the board's Settings, then **Pair a device**): the relay's address travels in the QR
   code, so the device learns it from there.

After changing anything in `relay/` (for example after updating Roundhouse), run `npx wrangler@latest deploy` in
`relay/` again. A relay deployed before the WebSocket and the usage count still works: both ends poll it, and the board
shows no count.

### What it costs

Cloudflare's free plan allows 100,000 requests a day, reset at 00:00 UTC, and you do not need a card. Each HTTP request
to the relay counts 1. A WebSocket held open costs nothing while it is quiet (the relay's Durable Object sleeps), its
"ping" every 45 s is answered by Cloudflare without waking it, and messages the relay sends down it are free. So the
cost is the messages the bridge and the phone post. Measured by `tests/relay-budget.test.mjs` (the relay's own code and
its usage count, on a fake clock, one hour each):

| | Requests an hour |
|---|---|
| Before (both ends poll; the board asks for 4 paths every 3 s), phone active | 15,840 (6.3 hours a day) |
| Before, phone idle | 720 |
| Now, phone idle or app closed | 13 |
| Now, the board open on the phone, nothing changing | 29 |
| Now, active use: something on the Mac changes every 20 s | 1,289 (77 hours a day) |
| Now, busy: a change every 5 s (the most the bridge pushes), 2 paths each | 6,509 (15 hours a day) |

So 6 hours of active use is about 8,000 requests, and even 6 busy hours fit. If the day's requests do run out,
Cloudflare refuses the relay's requests until 00:00 UTC: the app's board stops answering, and prompts stay on the Mac.

### The relay meter

**Settings > Devices** (on the Mac's board and in the app) shows today's count as a bar: "24,680 of 100,000 today".
From 50% a small gauge with the percent sits in the header left of the gear; at 80% the bar, the gauge and the gear's
dot turn amber with a warning, at 95% red. The bridge reads the count every 10 minutes, from one of two places:

- **Cloudflare's own count (exact), with a read-only token.** The free limit is for the whole Cloudflare account: every
  Worker request (the relay's and any other Worker's, a 404 from a stranger included) and, as a second limit of its
  own, every Durable Object request. Only Cloudflare's GraphQL Analytics API knows those numbers. To use it:
  1. In the Cloudflare dashboard: **Manage account > Account API tokens > Create Token > Custom token**. Name it
     "Roundhouse meter"; one permission: **Account | Account Analytics | Read**; Account Resources: your account.
     Create it and copy the token.
  2. Your account id: the dashboard's **Workers & Pages** overview shows it (32 hex characters), as does the URL
     `dash.cloudflare.com/<account id>/...`.
  3. On the Mac, in the bridge's state folder (Settings > Advanced > The rest shows it):
     ```sh
     umask 077; printf '{"accountId": "%s", "token": "%s"}\n' <account id> <token> > <state folder>/cloudflare-analytics.json
     ```
     (or `BRIDGE_CF_ACCOUNT_ID` and `BRIDGE_CF_ANALYTICS_TOKEN` in the launch agent's environment). No restart: the
     next reading uses it. The token can only read analytics; it is sent only to api.cloudflare.com and never shown.
     The meter then shows Worker requests and Durable Object requests, each against its 100,000.
- **The relay's own count, otherwise.** The relay counts each request, alarm and incoming WebSocket message (1/20) that
  reaches your channel's two topics, and the board says so under the bar. It is lower than Cloudflare's: it leaves out
  requests the Worker answers itself (its home page, a wrong address), the pairing topic and older pairings' topics,
  and the account's other Workers. (Before to-do #359 it also lost every count a sleeping topic had not yet written when
  Cloudflare evicted it, about 10 s after its last request: the board showed 504 while Cloudflare counted thousands.
  Redeploy `relay/` to get the fix.)

Cloudflare's dashboard shows the **last 24 hours**; the free limit, the relay and the meter count the **UTC day** from
00:00 UTC, so the two differ in the morning.

To remove it: `npx wrangler@latest delete` in `relay/`, and put the bridge back on ntfy.sh (remove the URL setting).
The tests run the Worker's code in node (`tests/relay-worker.test.mjs`, `tests/relay-budget.test.mjs`); nothing is
deployed by Roundhouse itself.
