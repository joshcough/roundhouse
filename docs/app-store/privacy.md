# App Privacy answers

What to enter on App Store Connect's **App Privacy** page, and why. The policy page itself is
[privacy-policy.md](privacy-policy.md).

## Privacy Policy URL

```
https://github.com/joshcough/roundhouse/blob/main/docs/app-store/privacy-policy.md
```

It works as soon as this file is on `main` (the repo is public) and needs no setup. Apple only needs a public page.

A nicer address, optional: turn on GitHub Pages for the repo (Settings > Pages > Deploy from a branch > `main`, folder
`/docs`). The same file is then also at `https://<github-user>.github.io/roundhouse/app-store/privacy-policy.html` (the repo owner's GitHub name). That
publishes every page under `docs/` as a site, so the GitHub address above is the default.

## Data collection

**"Do you or your third-party partners collect data from this app?" No.** The page then shows "Data Not Collected",
and no data types need to be filled in.

Apple counts data as collected when it leaves the device in a way that lets the developer or the developer's partners
get at it. Nothing in the app does that:

| What leaves the device | Where it goes | Why it is not "collected" |
|---|---|---|
| Chat messages, typed or dictated text, photos the user attaches, Allow / Deny answers, settings changes | The user's own Mac (the Roundhouse bridge), at the address the user enters or pairs | The user's own computer, not the developer's. The developer runs no server and never sees it. |
| The same, when the user pairs a relay | A relay address that travels in the pairing QR code from the user's own Mac: `https://ntfy.sh` by default, or the user's own Cloudflare Worker (`relay/`) | End-to-end encrypted on the devices (CryptoKit). The relay sees only ciphertext, sizes, timing and IP addresses; it is chosen by the user, not a partner of the developer. Off unless the user pairs. |
| The push device token | The user's own Mac (the bridge stores it to send notifications through Apple) | Same as the chat: the user's Mac. |
| Recorded speech, for dictation | On-device speech recognition; when on-device is not available, Apple's speech service; and, when the user's Mac offers it, a Whisper pass on the user's own Mac | Apple's own service under Apple's privacy policy, and the user's Mac. Nothing to the developer. |

What stays on the device: the address and token for each Mac, the relay pairing keys (the approve key is a Secure
Enclave key behind Face ID that never leaves the device), settings, drafts, and a cache of pictures.

The code agrees: `app/App/Sources/PrivacyInfo.xcprivacy` declares no tracking, no tracking domains and no collected
data types. There is no analytics, crash-reporting, advertising or attribution SDK in the app (`swift/Package.swift`
has no outside dependencies), and the only fixed internet address in the app's code is the default relay,
`https://ntfy.sh`, used only after pairing.

### Tracking

**No.** The app does not track: no data is linked with other companies' data, nothing goes to a data broker, and there
is no advertising. So there is no App Tracking Transparency prompt.

## If App Review asks

> Roundhouse AI connects only to a computer the user owns and sets up (the open source Roundhouse bridge on their Mac).
> The developer operates no server and receives no data from the app. An optional relay, picked by the user's own
> bridge, carries only end-to-end encrypted messages. The app declares no collected data in its privacy manifest.

## When this must change

Update both this page and the policy before shipping any of these: a server the developer runs (a hosted relay, a
push service, a hosted demo bridge), analytics or crash reporting, an account, or a default relay operated by the
developer. Each would make some data "collected" (at least the device token or diagnostics).
