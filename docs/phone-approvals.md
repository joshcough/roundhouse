# Phone approvals through a relay

This is for a Mac that cannot run Tailscale (for example, because it is already on another VPN), so the phone cannot
reach the bridge directly. The bridge and the Roundhouse app each talk **out** to a relay on the internet. Nothing on
the Mac listens on the internet. Every message is end-to-end encrypted, and the relay is not trusted. The design, and
the security review that shaped it: [plans/2026-12-13-phone-approvals.md](plans/2026-12-13-phone-approvals.md).

## Off by default

It is off unless you turn it on. While it is off, the bridge makes no request to any relay, creates no key, does not
read an old pairing, and the board shows nothing about phones.

- **On:** start the bridge with `--phone-relay on`, or set `BRIDGE_PHONE_RELAY=on` in its launch agent's environment.
  Then restart the bridge.
- **Off:** remove the flag or the variable and restart. Any value other than 1/on/true/yes is off. An old pairing stays
  on disk but is not read. To remove it, use **Forget phone** on the board or delete `<state>/phone-relay/`.
- **Relay:** `https://ntfy.sh` by default (no account needed). `--phone-relay-url` or `BRIDGE_PHONE_RELAY_URL` points
  it at any ntfy-compatible server, for example one you host. It must be `https://`.

## Pairing

1. On the Mac, open the board and press **Pair a phone**. It shows a QR code for 5 minutes.
2. In the Roundhouse app, open Phone approvals and scan the code. The phone shows an 8-character code.
3. The Mac shows its own dialog. Type the phone's code there. Only an exact match pairs.

The board then says "paired with <phone> (code ...)". A pairing that goes unused for 30 days stops working.

## Using it

A worker's permission prompt (and an auto-mode refusal card) appears in the app's Phone approvals list. Allow asks for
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
| A thief with your unlocked phone | See the prompts. | Approve. Every Allow or Deny needs Face ID or Touch ID, with the faces enrolled at pairing. Enrolling a new face voids the key. To remove the phone, use **Forget phone** on the board. |
| An outage of the relay | Stop phone approvals. | Approve anything. Prompts stay on the Mac. |

Time Machine backs up `pairing.json` like any other file in your home folder. To leave it out, run
`tmutil addexclusion <state>/phone-relay`.

## What rides the channel next

The channel is generic: typed, encrypted, signed envelopes in both directions. Approvals are its first use. Next, the
app's board will use it for chat, notes and to-dos when the phone has no direct way to the bridge (see "Follow-up" in
the plan). Decisions, pairing and forgetting stay off that path.
