# Publishing Roundhouse AI: the checklist

In order. **Owner** = the account holder, in App Store Connect (or on developer.apple.com).
**Claude** = a worker in this repo. The text to paste is in [listing.md](listing.md), [privacy.md](privacy.md) and
[review-notes.md](review-notes.md); the screenshots are in [screenshots/](screenshots/).

## 1. Claude: get a build that may go to the store

1. **Wait for the open pull requests to merge** (to-do #508), so the store build is `main` with all of them.
2. **No built-in bridge address in the store build: done.** `app/tools/testflight.sh --store <build>` writes
   `Secrets.swift` with `bridgeURL = nil` (the owner's own file waits in `App/build` and comes back afterwards), and
   `check-release.sh --store` fails unless it says so and fails on any private host or address in the bundle (a
   `*.ts.net` name, a 10/8, 172.16/12, 192.168/16 or 100.64/10 address, this Mac's own names, or its home folder:
   Release is stripped, so no source path stays in the binary). Plain
   `testflight.sh <build>` is still the owner's TestFlight build with his Mac's address. Tests:
   `tests/store-build.test.mjs`.
3. **Demo mode: done** ([review-notes.md](review-notes.md)): first-run setup offers Try the demo; `DemoUITests` covers
   a fresh install through every tab.
4. **Screenshots: retaken from the demo** (same sizes): `screenshots/` holds them. To take them again: a 6.9-inch
   iPhone (a Pro Max) and an iPad Pro 13-inch simulator, `xcrun simctl status_bar <udid> override --time 9:41 --batteryState
   charged --batteryLevel 100 --cellularBars 4 --wifiBars 3`, then
   `SIM=<udid> TEST_RUNNER_STORE_SHOT_DIR=<folder> app/tools/uitest.sh StoreShotsUITests` (it skips without the
   folder). The dev target's display name was set to "Roundhouse" for the run (not committed).
5. **Upload** from a clean `main`: `app/tools/testflight.sh --store <build>` with a build number above the last
   TestFlight upload; it runs `check-release.sh --store` before and after the archive. The build shows in App Store
   Connect after processing (10 to 30 minutes). Version stays `1.0`. That build has no address for the owner's Mac
   either: his own phone adds it once (Settings, Connection), or keeps using a `testflight.sh` build.

Optional tidying before a public build: `ChatAppHost.dictationWords()` (the recognizer's hint words) and the
`INAlternativeAppNames` of `RoundhouseChatProd` still list names from earlier projects and old app names.

## 2. Owner: account and agreements (once)

1. **Business > Agreements**: the Free Apps agreement is active, and the latest Apple Developer Program License
   Agreement is accepted (a banner says so if not). A free app needs no paid-apps agreement, tax or banking forms.
2. **Business > EU Digital Services Act trader status**: say whether you are a trader. A hobby, free, no-revenue app
   can be "not a trader"; a trader's address, phone and email are shown on the EU store page. If unsure, leave the EU
   out in step 5 for now.

## 3. Owner: App Information page

The app record "Roundhouse AI" (bundle id `com.joshcough.nightroll`) already exists from TestFlight; the same record
goes to the store.

- Name, subtitle: [listing.md](listing.md).
- Category: Developer Tools; secondary Productivity.
- Content Rights: "contains, shows or accesses third-party content": No.
- Age Rating: Edit, answer as in [listing.md](listing.md), "Age rating".

## 4. Owner: App Privacy page

- Privacy Policy URL: `https://github.com/joshcough/roundhouse/blob/main/docs/app-store/privacy-policy.md` (live once
  this pull request is merged).
- Get Started > "Do you or your third-party partners collect data from this app?" **No** > Save > **Publish**.

## 5. Owner: Pricing and Availability

- Price: Free (USD 0, tier 0).
- Availability: all countries, or all but the EU until step 2.2 is settled.
- Leave "Make this app available on Apple Silicon Macs" and Apple Vision Pro off: the Mac has its own board, and the
  app was not tested there.

## 6. Owner: the version page ("iOS App 1.0 Prepare for Submission")

- **Previews and Screenshots**: iPhone 6.9" display: drag in the five `screenshots/iphone-*.png` (1320 x 2868; chat,
  Work, To do, MRs, Allow / Deny), in their numbered order. iPad 13" display: the three `screenshots/ipad-*.png`
  (2064 x 2752; chat, the whole board, Allow / Deny). Apple scales them for the smaller sizes.
- **Promotional Text, Description, Keywords, Support URL, Marketing URL**: [listing.md](listing.md).
- **Version**: 1.0. **Copyright**: `2026` and the holder named in NOTICE.
- **Build**: "Add Build", pick the one from step 1.5 (the `--store` one, never a plain TestFlight build: that one
  carries the owner's Mac's address). No export compliance question: the build already says it uses
  only exempt encryption ([listing.md](listing.md), "Export compliance").
- **App Review Information**: untick "Sign-in required". Contact: your name, phone and email (only Apple sees them).
  Notes: paste from [review-notes.md](review-notes.md) (reviewers tap "Try the demo"). No attachment needed.
- **App Store Version Release**: "Manually release this version".

## 7. Owner: submit

Save, **Add for Review**, then **Submit to App Review**. Review usually takes a day or two. A rejection arrives in
App Store Connect's Resolution Center: paste it to Claude, who answers it (from [review-notes.md](review-notes.md),
"Guideline risks") or fixes the build. Once approved, press **Release this version**.

## Known gaps (not blockers for 1.0)

- **Push notifications work only on a Mac holding the app owner's APNs key** ([../apns.md](../apns.md)). Other users'
  bridges have no key for this bundle id, so they get no pushes: the app's Settings says "Not set up on the Mac", and
  everything else works. A fix means a push service run by the developer (and then the device token is "collected":
  update [privacy.md](privacy.md)). The listing does not promise push.
- **The TestFlight build's entitlements** (`app/App/Prod.entitlements`) lack the time-sensitive notification
  entitlement, so cards do not break through a Focus in this app. Only matters together with push.
