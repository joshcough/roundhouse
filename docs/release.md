# Release plan

The one current plan for getting Roundhouse to other people. Update it when a step is done; do not start a second plan.
**Owner** = the account holder (GitHub, Apple developer account, App Store Connect). **Claude** = a worker in this repo.

Order: **external TestFlight by public link first, the App Store after.** TestFlight needs a lighter review and tells us
what new users hit before the store's review does.

## Done

- **Public repo** under Apache-2.0 (LICENSE, NOTICE), a fresh history; `install.sh` with `--dry-run`, asking before each
  change, and `tools/uninstall-agent-console.sh` that removes exactly what it added. Setup guide: [setup.md](setup.md).
- **The app's own App ID and App Store Connect record**, "Roundhouse AI", with an internal TestFlight group. Upload and
  release checks: `app/tools/testflight.sh`, `app/tools/check-release.sh` (privacy manifest included).
- **Phones without Tailscale**: the end-to-end encrypted relay for approvals and the whole app
  ([phone-approvals.md](phone-approvals.md)); pairing by QR code from the board's Settings. A TestFlight user follows
  [setup.md](setup.md), "With a TestFlight invite".
- **Token only from other machines**: `BRIDGE_TOKEN_SCOPE=remote` ([install.md](install.md)).
- **Store texts written** (pull request `app-store`, not yet merged): [app-store/listing.md](app-store/listing.md),
  [app-store/privacy.md](app-store/privacy.md), [app-store/privacy-policy.md](app-store/privacy-policy.md),
  [app-store/review-notes.md](app-store/review-notes.md), the screenshots beside them, and the
  click-by-click [app-store/checklist.md](app-store/checklist.md).

## In progress

- **Store build mode** (Claude): a build with no built-in bridge address, and `check-release.sh` failing on any other
  value ([app-store/checklist.md](app-store/checklist.md), step 1.2).
- **"Try the demo" mode** (Claude): the app runs on an in-app made-up bridge, so a reviewer without a Mac can use it
  ([app-store/review-notes.md](app-store/review-notes.md), option A).

## Left, in order

1. **Owner: confirm employment terms allow publishing** this project and the app. Gate for everything below.
2. **Claude: merge the `app-store` pull request** so the privacy policy URL is live.
3. **Claude: land the store build mode and the demo mode**, then retake the screenshots from the demo (same sizes).
4. **Claude: one install on a clean Mac user account**, following only the README and [setup.md](setup.md), through to a
   paired TestFlight device. Fix every step that needed knowledge not in the docs.
5. **Claude: an installer option for reaching the bridge from the local network.** Today the launch agent is written
   with `--host 127.0.0.1`; listening wider needs a hand edit of the plist, which `--install` overwrites. The option
   should set the host and `BRIDGE_TOKEN_SCOPE=remote` together. (Not needed for the relay path.)
6. **Claude: upload a store build** from a clean `main` (`app/tools/testflight.sh <build>`), and write the TestFlight
   "What to Test" and beta description text beside [app-store/listing.md](app-store/listing.md).
7. **Owner: external TestFlight.** In App Store Connect add an external group, attach the build, paste the beta texts
   and [app-store/review-notes.md](app-store/review-notes.md), submit for beta review, then turn on the **public
   link**. Put the link in the README (Claude).
8. **Watch the first testers** (Claude): their questions become To do rows and doc fixes.
9. **Owner and Claude: the App Store**, steps 2 to 7 of [app-store/checklist.md](app-store/checklist.md) (agreements,
   App Information, App Privacy, pricing, the version page, submit). Claude answers review rejections.

## Not in this release

- **Push for other people's Macs.** Push needs the app's Apple Push key, which only the owner holds
  ([apns.md](apns.md)); other users' bridges cannot push. Fixing it needs a push relay run by the developer (a running
  cost, and the device token becomes collected data). Not built; the listing does not promise push. Decide after
  TestFlight feedback (owner).
- **A Mac app of its own or a hosted board.** The Mac has the web board; the bridge is local by design.
