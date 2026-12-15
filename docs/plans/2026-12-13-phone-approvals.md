# Plan: phone approvals over an internet relay (and a channel for more)

Status: done (built 2026-12-13 and 2026-12-14, the app over the relay included). The reference is docs/phone-approvals.md; this file is the design record. Goal: answer a worker's permission prompt from the iPhone when the Mac cannot run
Tailscale (it is already on another VPN), so phone and bridge cannot reach each other directly. Both talk OUT to a
relay on the internet. Approvals ship first; the same channel must later carry chat, notes and to-dos, because for a
Mac like that the relay is the phone's ONLY way to the bridge.

## Hard rules

1. **Off by default.** `--phone-relay on` or `BRIDGE_PHONE_RELAY=on` (1/on/true/yes) turns it on; anything else is off.
   While off: the bridge makes no request to any relay, generates no key, reads no pairing file, starts no timer, and
   the board shows nothing about phones (`GET /v1/status` has no `phone` field; every `/v1/phone/*` route is 404).
   A test runs a bridge with the setting off and a counting fake relay and asserts zero requests and no files.
2. **Outbound HTTPS only.** The bridge POSTs and polls; nothing listens on the internet. The relay URL
   (`BRIDGE_PHONE_RELAY_URL`, default `https://ntfy.sh`) must be `https://`; plain `http://` is taken only for
   `127.0.0.1` / `localhost` (tests). A bad URL with the setting on: the feature stays off and the log says why.
3. **Never auto-allow.** Relay down, a bad message, a failed check, an expired answer: the card is not decided by the
   phone and falls back to the existing Mac flow (terminal prompt, or the board + Mac dialog with `--mac-confirm`).
4. **No new dependencies.** Node's `crypto`; on the phone, CryptoKit (and AVFoundation for the camera).

## Relay: ntfy.sh (chosen)

Options: (a) ntfy.sh topics, no account; (b) a Cloudflare Worker + KV in `relay/`, deployed to the user's account.
Chosen: **ntfy.sh**. It works today with no account and no deployment, so the user can try it on this Mac at once; its
API is tiny (`POST /<topic>` with a text body; `GET /<topic>/json?poll=1&since=<id>` answers cached messages as
NDJSON, kept 12 h); and any self-hosted ntfy server speaks the same API, so `BRIDGE_PHONE_RELAY_URL` can point at one
later with no code change. A Worker would add a deploy step and an account for no security gain: the relay is untrusted
either way (everything is end-to-end encrypted and authenticated). Costs of ntfy.sh: topics are public to whoever
knows the name (names are 128-bit secrets derived from the pairing key), per-IP rate limits (the bridge polls only
while it has something open, at most every 6 s), message bodies must stay under 4 KB (enforced; longer card text is
cut and says so), and the relay sees IP addresses and timing. Requests carry `Firebase: no` and no title/tags.

## Keys and pairing

- **Pairing secret S** (32 random bytes) and an **ephemeral X25519 key pair B** for the bridge, made only when the user
  presses **Pair a phone** on the Mac's own keyed board (loopback only; not an app-board route; 3 a minute). In memory
  only, valid 5 minutes, one pairing at a time. The board draws the QR code
  `rhpair1:<base64url S>:<base64url B.pub>:<relay URL>` (the bridge's own small QR encoder, no dependency).
- From S alone (HKDF-SHA256, salt `roundhouse-relay-v1`): the pairing key `Kp` and the pairing topic. Used only for the
  two pairing messages.
- **Phone keys**, made at pairing:
  - an ephemeral X25519 key pair P (CryptoKit Curve25519), thrown away after pairing;
  - `device` key (Secure Enclave P-256, needs the phone unlocked): signs every envelope the phone sends;
  - `approve` key (Secure Enclave P-256, `.biometryCurrentSet`: Face ID / Touch ID on every use, no passcode
    fallback, void if the enrolled faces change): signs every Allow / Deny.
- Phone → bridge on the pairing topic, under Kp: `{type: "pair", x: P.pub, device, approve, name}` signed by both
  Secure Enclave keys. **The channel key K = HKDF(X25519(B, P), salt S)**; the two channel topics and the pairing id
  (`pid`) come from K. So someone who saw the QR (a screenshot, a screen share) learns nothing about K.
- Bridge: on the first valid pair message it shows its own **Mac dialog with a text field**: "A phone named '<name, 32
  printable chars>' wants to pair. Type the code its screen shows." The code is 8 hex digits of
  SHA-256(x ‖ device ‖ approve). Only an exact match stores the pairing; anything else (Cancel, a wrong code, the 120 s
  give-up, no GUI) stores nothing. A second, different pair message before the dialog is answered cancels the pairing.
- Stored: `<state>/phone-relay/pairing.json` (0600, dir 0700): {K, topics, pid, device and approve public keys, name,
  code, pairedAt, lastUsedAt}. A pairing unused for 30 days is void. The bridge answers `{type: "paired"}` under Kp.
- **Forget phone** on the board deletes the file (taking authority away needs no dialog). Pairing again replaces it.
- The bridge reads the pairing file at start only when the setting is on; wrong permissions or a bad shape: ignored and
  logged (not paired). Turning the setting back on with an old pairing logs "paired since <date>" and the board shows it.

## The channel (generic)

Every message, either direction, is one ntfy message whose body is `rh1.<base64url(nonce12 ‖ ciphertext ‖ tag16)>`,
AES-256-GCM under K, AAD = `rh1|v1|<direction>` (`to-phone` / `to-bridge`) so a message can never be reflected back the
other way. The plaintext is an envelope:

```
{v: 1, type: "<string>", id: "<16 random bytes, base64url>", t: <ms since epoch>, body: {...}}
```

- Bridge → phone envelopes are authenticated by GCM under K (only K's holders made them).
- Phone → bridge envelopes carry the body as the exact JSON string the phone wrote (`bodyJson`) and `sig`: ECDSA
  P-256/SHA-256 (raw r‖s, ieee-p1363; DER is refused) by the **device** key over
  `rh1-env\n<direction>\n<type>\n<id>\n<t>\n<sha256(bodyJson bytes)>`. No canonical JSON anywhere: hashes and
  signatures are over exact bytes. Holding K is not enough to speak as the phone.
- **Freshness / replay**, every received envelope: |now − t| ≤ 2 min, `id` not seen before (seen ids kept 10 min),
  else dropped. Size ≤ 4 KB; a poll reads at most 256 KB and 200 messages. Unknown `type`: dropped (logged), so new types can be added later without breaking.
- Delivery: the receiver polls `GET <relay>/<topic>/json?poll=1&since=<last ntfy id>` (first poll: `since=<start
  time>`). Bridge polls `to-bridge` every 6 s only while it has a card out on the phone or a pairing window open.
  Types are dispatched to handlers; approvals register `prompt`/`closed` (out) and `answer` (in). Chat, notes and
  to-dos later register their own types on the same channel (see Follow-up).

## Approvals on the channel

- Which cards: `permission` and `blocked` (the ones Allow/Deny decide), when the setting is on and a phone is paired.
- A card counts as decidable when any path exists: tailnet listener, `--mac-confirm`, or the phone. If the phone is the
  ONLY path, `POST /v1/asks` sends the prompt before answering (3 s timeout); if the relay POST fails the card is not
  stored and the hook gets `decidable: false`, so the prompt stays at the Mac's terminal as today. With another path,
  the send is fire-and-forget.
- `prompt` body: `{ask, kind, tool, what, command, reason, repo, worker, expiresAt, allowable}` built from the stored
  card. Every send is a fresh envelope (new id and time); the bridge keeps `ph = sha256(those plaintext bytes)` and
  never re-sends a stored envelope, so an answer to an older send (before a restart) never matches.
- **No cut text can be allowed**: if the card's full text does not fit the 4 KB message, the prompt goes out with
  `allowable: false` (shown with Deny only, "too long for the phone: decide on the Mac") and the bridge refuses an
  Allow for it. The phone shows control and bidi characters escaped.
- **Phone expiry**: `phoneExpiresAt = min(card.expiresAt, sentAt + 5 min)`. If the phone is the only path, the card's own
  expiry is cut to that too. What the hook then does (tools/bridge-hook.mjs permissionRequest): a worker's expired card
  falls back to the terminal prompt; the main session's is denied with the timeout message. Never an allow.
- `answer` body (phone → bridge): `{ask, decision: "allow"|"deny", ph, t, n, asig}` where `asig` is the **approve** key's
  signature over `rh1-answer\nv1\n<pid>\n<ask>\n<decision>\n<ph>\n<t>\n<n>` (Face ID at that moment).
- The bridge decides only when ALL hold: envelope decrypts and its device signature verifies; freshness and replay
  checks pass; `ask` is an open card this bridge sent to the phone; `ph` equals the hash the bridge kept for it
  (binds the answer to exactly the text the phone showed); `decision` is exactly `allow` or `deny`; `t` is within
  [sentAt − 30 s, phoneExpiresAt]; `n` (16 bytes) unseen; `asig` verifies against the paired approve key. Then
  `decideAsk(card, decision, card.app, "phone")`. Anything else: dropped, logged in asks.jsonl, card untouched. First
  decision wins (existing rule), so a replayed answer to a closed card does nothing.
- When a card closes by any path (or a send timed out), the bridge sends `closed {ask, status}` so the phone removes
  it; the phone also drops any prompt past its `expiresAt`.

## Threat model (goes into docs/phone-approvals.md)

- Relay (or anyone who learns a topic name): sees ciphertext, sizes, timing, IPs. Cannot read prompts, forge a prompt
  (GCM), forge or alter an answer (device + approve signatures), replay one (id/nonce/time/first-wins), or reflect one
  (AAD direction). Can drop or delay messages: then the card times out and falls back to the Mac. Can flood a topic:
  bounded by size/rate checks; worst case no phone approvals.
- Mac compromise by a same-user process (including an AI with an unrestricted shell): it can read K and the topics, so
  it can read prompts and post fake prompts to the phone, but it cannot approve: approvals need the approve key, in the
  phone's Secure Enclave behind Face ID, and a fake prompt's answer names an id/hash the bridge never sent. It could
  rewrite pairing.json to a key of its own and restart the bridge: that is the same trust level as editing the bridge's
  code or launch agent (out of scope, as for the tailnet path); a guard in the hook (only an accident catcher: a script can build the path)
  refuses tool calls naming the phone-relay folder; the real check is the board showing the paired phone's name and
  code. K sits in pairing.json; Time Machine backs it up unless excluded (docs say how).
- Pairing hijack (a process reading the QR from the board): it must win the race AND the user must type, into the
  Mac's dialog, a code its fake phone made, while their own phone shows another; two answers cancel the pairing.
  A passive QR leak gives nothing (K needs an X25519 private key).
- Stolen phone, unlocked: no approval without the owner's face (approve key, biometryCurrentSet). Stolen and the thief
  enrolls a face: the key is voided. Remedy either way: Forget phone on the board.
- Relay down: cards fall back to the Mac flow; nothing is allowed.

## iPhone (Roundhouse app)

- Swift package (`swift/Sources/BridgeChat/PhoneRelay*.swift`): QR payload parse, HKDF, AES-GCM seal/open, envelope
  sign/verify, answer building, a `PhoneRelayClient` (URLSession poll/post), a `PhoneSigner` protocol (Secure Enclave in
  the app, software keys in tests). Unit tests include cross-language vectors made by the Node code
  (tests/fixtures/phone-relay-vectors.json): Swift decrypts the bridge's envelope and checks hashes; Node verifies
  signatures made by CryptoKit.
- App: a "Phone approvals" screen reachable from the app with no bridge connection: Pair (camera QR scanner, shows the
  code), the list of open prompts (polled every 5 s while on screen), Allow / Deny (Face ID via the approve key),
  Forget.
  Built in this PR as `PhoneApprovalsView` in the Swift package (compiled for iOS). Not in this PR: the app target's
  entry point to it and the vendor sync (`app/tools/bridgechat-sync.sh --ref <merged sha>`), then a device build.

## Tests

- Node: crypto round trips and every rejection (bad sig, wrong approve key, wrong ph, replay, stale t, wrong
  direction, too big); QR encoder against a stored known-good matrix (checked once with CoreImage's QR detector);
  bridge process with a fake ntfy server: OFF = zero requests, no files, 404s, no status field; ON+paired: a card
  reaches the relay encrypted (no plaintext summary in the body), a valid answer allows, invalid ones do nothing,
  relay down → `decidable: false`; pairing with the fake confirm runner (Allow stores, Deny stores nothing, two phones
  cancel).
- Board (spago): the Phone section decodes and renders only when `status.phone` is present.
- Swift: the package tests above (`swift test --filter PhoneRelay`).

## Follow-up: the app over the relay

Done (2026-12-14) as described in docs/phone-approvals.md, "The app over the relay": rpc behind `--phone-relay-board on`,
request etags instead of pushed deltas (one short "same" message per unchanged read), and the `relay/` Worker. The original
note follows.


Register more envelope types on the same channel: phone → bridge `rpc {method, path, body}` limited to an allowlist
equal to APP_BOARD_ROUTES (the app's board already speaks only these), answered by bridge → phone `rpc-reply`
(chunked for > 3 KB bodies, or a short poll-driven sync of `status`/`thread`/`todos` deltas), with the board's existing
narrowing and rate limits; the app's BoardRelay gets a second transport that uses it when no direct bridge is set.
Decisions, pairing and forget stay off the rpc allowlist in code (rpc is signed by the device key only, no Face ID).
Push: a content-free "something waits" ping needs a push path (ntfy's own iOS app, or APNs from the bridge as today).

## Changes from the security review

Must-fix, done in the design above: K from an X25519 exchange, not from the QR; the pairing dialog takes the typed code
and the pairing routes are keyed-board-only and rate limited; cut text is never allowable; the phone's name is capped
and the code comes from the bridge. Should-fix: exact-bytes signing (bodyJson); a fresh envelope per send; pid and v in
the answer signature; the expiry fallback stated as the hook does it; `closed` after a timed-out send and the phone
drops expired prompts; 30-day idle expiry and "paired since"; decisions never on the future rpc allowlist; poll caps.
Nits: DER refused, `v1` in the AAD, a second pair message cancels, the hook guard called what it is.
