# App Store listing: ready to paste

Text for App Store Connect, field by field. The limits are Apple's; every value below fits its limit.
The order of the screens is in [checklist.md](checklist.md).

The App Store app is the `RoundhouseChatProd` target in `app/App/project.yml`: bundle id `STORE_BUNDLE_ID`
(today `com.joshcough.nightroll`), the record already used for TestFlight ("Roundhouse AI"). The home screen shows
**Roundhouse** (`CFBundleDisplayName`); the store name can be longer.

## App Information (App Store Connect > the app > App Information)

| Field | Value |
|---|---|
| Name (30) | `Roundhouse AI` |
| Subtitle (30) | `Watch and steer coding agents` |
| Primary category | Developer Tools |
| Secondary category | Productivity |
| Content rights | "Does your app contain, show, or access third-party content?" **No**. The app shows only what the user's own Mac sends it. |
| Age rating | See "Age rating" below. |

Keep "Claude" out of the name, subtitle and keywords (Guideline 2.3.7 and 5.2.1: another company's trademark). Saying
that the app works with Claude Code in the description is fine.

## Version page (the "1.0 Prepare for Submission" page)

### Promotional text (170; can be changed later without a new review)

```
Your coding agents keep working while you are away from your desk. See every worker, answer its questions and approve its commands from your iPhone or iPad.
```

### Description (4000)

```
Roundhouse AI is the iPhone and iPad side of Roundhouse, a free, open source companion for people who run Claude Code on a Mac.

On the Mac, one Claude Code session takes your messages and hands bigger jobs to background workers. Roundhouse puts all of it on one board you can carry:

• Chat: talk to the session on your Mac, by typing or by voice. Its notes and what it is doing now come back as it works.
• Work: every worker on one list, with what it is doing, how long it has run, and its report when it finishes.
• To do: what is waiting on you, what Claude is doing next, and rows that tick themselves when the work they wait on is done.
• Pull requests: your open changes, stacked branches, failing checks and review comments, at a glance.
• Approvals: when a worker asks to run a command, read exactly what it wants and Allow or Deny it. Allow asks for Face ID.
• Questions with a default: when Claude needs a decision, it asks with options and says what it will do if you do not answer.

Connect the way that suits your network: directly over your home Wi-Fi or a private VPN, or through an end-to-end encrypted relay when your Mac cannot be reached directly. Several Macs? Each gets its own profile, and you switch with a tap.

Private by design: there is no account and no Roundhouse server. The app talks only to your own Mac. Through the relay, every message is encrypted end to end on your devices, so the relay cannot read it.

Requires a Mac running the free Roundhouse bridge (github.com/joshcough/roundhouse) and Claude Code. Without one, try the built-in demo to see how it works.
```

The last sentence names the demo mode from [review-notes.md](review-notes.md). Until that ships, end the
description at "...and Claude Code."

Push notifications are left out of the description on purpose: today they only work for a bridge that holds the app
owner's APNs key (see [checklist.md](checklist.md), "Known gaps").

### Keywords (100, commas, no spaces after them)

```
agents,coding,developer,terminal,approvals,pull requests,to-do,remote,companion,code review,workers
```

99 characters. Words already in the name (Roundhouse, AI) are left out: Apple indexes the name anyway.

### URLs

| Field | Value |
|---|---|
| Support URL | `https://github.com/joshcough/roundhouse/issues` |
| Marketing URL (optional) | `https://github.com/joshcough/roundhouse` |
| Privacy Policy URL (App Privacy page) | `https://github.com/joshcough/roundhouse/blob/main/docs/app-store/privacy-policy.md` (see [privacy.md](privacy.md)) |

### Other fields

| Field | Value |
|---|---|
| Version | `1.0` (`MARKETING_VERSION` of `RoundhouseChatProd`) |
| Copyright | `2026` followed by the holder named in the repo's NOTICE file (Apple adds the ©) |
| Routing app coverage file | none (not a routing app) |
| Sign-in required | No (App Review Information: untick "Sign-in required") |
| Version release | "Manually release this version" for the first one, so it goes live when you choose |

## Age rating

Answers for App Store Connect's age rating questionnaire. Every content question is **None** or **No**; the app
makes no content of its own and shows only what the user's own Mac sends it.

| Question | Answer |
|---|---|
| Violence (cartoon, realistic, prolonged, graphic), horror or fear themes | None |
| Sexual content, nudity | None |
| Profanity or crude humor | None |
| Alcohol, tobacco or drug use or references | None |
| Mature or suggestive themes | None |
| Simulated gambling, contests | None |
| Medical or treatment information; health or wellness topics | None |
| Unrestricted web access | **No**. The board is bundled in the app; a tapped link opens in Safari, outside the app. |
| User-generated content shared with other users | **No**. The only conversation is between the user and their own Mac. |
| Messaging or chat between users | **No** (same reason). |
| Advertising | No |
| Gambling (real money) | No |
| Loot boxes | No |
| Parental controls, age assurance | No |
| A chatbot or AI assistant, if the form asks | **Yes**: the user talks to an AI coding assistant running on their own Mac. Take the rating the form then works out. |

Expected result: 4+ (or the age the form sets for an AI assistant, if it asks that question).

## Export compliance (encryption)

`Info-Prod.plist` already sets `ITSAppUsesNonExemptEncryption = NO` (written from `app/App/project.yml`, checked by
`app/tools/check-release.sh`), so App Store Connect does not ask for each build. If it ever asks:

- "Does your app use encryption?" **Yes**. It uses HTTPS (Apple's URLSession and WKWebView), and the relay's end to end
  encryption: CryptoKit (Curve25519 key agreement, HKDF, AES-GCM, P-256 signatures in the Secure Enclave) in
  `swift/Sources/BridgeChat/PhoneLink.swift` and `PhoneRelay.swift`, and the browser's Web Crypto in
  `board/src/Bridge/Link.js` (WebKit's).
- "Which type of encryption algorithms does your app implement?" **None of the algorithms mentioned above**. Every
  algorithm is the encryption built into Apple's operating system (CryptoKit, Security, URLSession, WebKit). The app
  ships no crypto library of its own and no proprietary algorithm.
- So the app is exempt: no export documentation, no annual self-classification report, and no French encryption
  declaration.
