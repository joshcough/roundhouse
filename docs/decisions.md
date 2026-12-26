# Decisions

Decisions made along the way that are worth knowing, one dated entry each. The bridge's decisions job
writes them here from its Catch up list; edit or remove an entry freely.

## 2026-12-12

### Turn off GitHub's CI failure emails

- Worth knowing: your to-do, done by Claude
- Why: you're tired of CI failure emails (msg 99). Red CI on main now reaches Claude as a 'CI red' to-do, so the emails aren't needed. Steps: github.com → your profile picture → Settings → Notifications → under 'System', find 'Actions' → open its dropdown → untick 'Email' and keep 'On GitHub' (or choose 'Don't notify') → Save. Done when a failed run no longer sends an email.
- Link back: to-do #33 (the To-do tab's Catch up)

<!-- decision 2026-12-12 #33 -->

### Approve: refresh the Claude hook entries so refusal cards work (settings change)

- Worth knowing: your to-do, done by Claude
- Why: refusal cards (PR #26) need each Mac's PermissionDenied hook entry updated (--retry-cards, 660 s timeout) via 'hook-install --write' (home) or install-agent-console (work). That edits Claude Code settings.json, which I only do with your yes. Until then the old entry keeps today's behaviour, which is safe. Steps: say 'yes, refresh the hooks' in chat after PR #26 merges; I run it on this Mac and sen
- Link back: to-do #55 (the To-do tab's Catch up)

<!-- decision 2026-12-12 #55 -->

### Make an App Store Connect API key so TestFlight works from this Mac

- Worth knowing: your to-do, done by Claude
- Why: TestFlight build 7 (to-do #35) can't upload from this Mac: no App Store Connect API key and no distribution profile, and you're away from the home Mac for a month. Steps: 1) appstoreconnect.apple.com → Users and Access → Integrations → App Store Connect API → Generate (role App Manager) → download the .p8 (one chance). 2) Put it in ~/.appstoreconnect/ on this Mac. 3) Send Claude the Key ID and Iss
- Link back: to-do #63 (the To-do tab's Catch up)

<!-- decision 2026-12-12 #63 -->

## 2026-12-13

### Decide: approve from the phone (needs Tailscale on the Mac running the bridge)

- Worth knowing: your to-do, done by Claude
- Why: phone/iPad Allow/Deny goes over the tailnet. A bridge only accepts it with BRIDGE_DECIDE_ADDR, BRIDGE_APPROVER and BRIDGE_APPROVER_IPS in its launch agent. Today: the work bridge has none (so no cards at all there); the home bridge has only BRIDGE_MAC_CONFIRM=1 (board approvals with a Mac dialog), and this Mac has no Tailscale. Steps if yes: install Tailscale on this Mac, then Claude adds the thre
- Link back: to-do #44 (the To-do tab's Catch up)

<!-- decision 2026-12-13 #44 -->

### TestFlight from this Mac: make an App Store Connect API key (about 5 min, any browser)

- Worth knowing: your to-do, done by Claude
- Why: build 7 of the Agent Console can't upload from this Mac without an App Store Connect API key; you're away from the home Mac for a month. With the key, Claude lets Xcode make the distribution profile and uploads the build itself. Steps: 1. Open https://appstoreconnect.apple.com and sign in with your Apple developer account. 2. Users and Access, then the Integrations tab, then App Store Connect API,
- Link back: to-do #64 (the To-do tab's Catch up)

<!-- decision 2026-12-13 #64 -->

### Plug in the iPad so it can get the new Roundhouse icon

- Worth knowing: your to-do, done by Claude
- Why: the Mac app now has icon G, but no iPad is paired with this Mac (xcrun devicectl list devices shows only simulators). Steps: connect the iPad to this Mac by USB, unlock it, tap Trust. Then tell me in chat, and I'll build and install the app on it.
- Link back: to-do #231 (the To-do tab's Catch up)

<!-- decision 2026-12-13 #231 -->

### Install Tailscale on this Mac so you can approve from your iPhone

- Worth knowing: your to-do, done by Claude
- Why: you want to approve worker permission prompts from your iPhone (msg #385). The phone sends Allow/Deny to the bridge over Tailscale, and this Mac doesn't have Tailscale yet. It also lets the Roundhouse app on your iPad and iPhone reach this Mac's bridge. Steps: 1. Install Tailscale on this Mac, from the Mac App Store or https://tailscale.com/download/mac. 2. Open it and sign in with the same accoun
- Link back: to-do #246 (the To-do tab's Catch up)

<!-- decision 2026-12-13 #246 -->

## 2026-12-14

### Set up your own relay so the Roundhouse app works from iPhone/iPad (about 10 min)

- Worth knowing: your to-do, done by Claude
- Why: you can only reach the bridge from your a second Mac (msg #427). The relay code is merged (a77bd51e) but needs your own free Cloudflare relay, which only you can create. Steps: 1) make a free account at cloudflare.com. 2) Tell me 'relay account ready': I'll run the deploy (npx wrangler login opens a browser window for you to approve, then deploy), switch the home bridge's relay settings on and restart
- Link back: to-do #280 (the To-do tab's Catch up)

<!-- decision 2026-12-14 #280 -->

### Tell coordinator: Start the merge loop (a run_in_background job or a launch agent). The home bridge's env must reach the bridge CLI so it can tick steps and add to-dos on 8788.

- Worth knowing: your to-do, done by Claude
- Why: Proof: Local tests pass: tests/live.test.mjs 7/7 (temp git repos with a bare origin, a fake gh and a fake bridge CLI); coordinator-brief-steps 3/3; docs-check 7/7; lint 3/3; scrub 4/4; report-schema 6/6; coordinator-attention 1/1. On PR #36 GitHub's checks passed: test 1/2/3, board, changes, emails and install passed; ios-app and swift were skipped. I squash-merged #36 as 5a289fd3 on origin/main a
- Link back: to-do #381 (the To-do tab's Catch up)

<!-- decision 2026-12-14 #381 -->

### Tell the owner: Not fixed, older than this change: chat-app.sh (the work side of update-bridges.sh) inherits CLAUDE_CONFIG_DIR=~/.claude-home, so the work coordinator install went to ~/.claude-home and its

- Worth knowing: your to-do, done by Claude
- Why: Proof: bash -n ok; update-bridges.sh real run: 'live is 7c774cfff: origin/main + 0 branches', bridge restarted, bridge-commit-check passed; curl 127.0.0.1:8788/health -> commit 7c774cfffdc5402f282b80b9de56a990760aca03 branch live; main checkout stayed on main with 0 changed files; com.nrchat.live-merge.home running pid 19868, log empty because nothing is recorded; claude-skills PR #49 MERGED 6d594
- Link back: to-do #385 (the To-do tab's Catch up)

<!-- decision 2026-12-14 #385 -->

## 2026-12-15

### Check whether the Retro import is still slow on the phone

- Worth knowing: your to-do, done by Claude
- Why: the open-items check asked if the 40+ minute Retro import (#1399) is still a problem on the phone. the owner hasn't tried since the first import (msg #398). Steps: on the iPhone, open Retro Dev or Retro Player and import a game collection the way you did the first time. Note roughly how long it takes, then tell Claude. Done: you've reported the time, or said it's fine.
- Link back: to-do #253 (the To-do tab's Catch up)

<!-- decision 2026-12-15 #253 -->

### Send me one chat message from your iPhone on home Wi-Fi, and one off Wi-Fi

- Worth knowing: your to-do, done by Claude
- Why: The new Roundhouse Dev build (installed today) should go direct on the same Wi-Fi and through the relay otherwise. The bridge records which road each message took; I'll check both. The work email rewrite (#479) waits on this proof.
- Link back: to-do #521 (the To-do tab's Catch up)

<!-- decision 2026-12-15 #521 -->

## 2026-12-16

### Invite your coworker to Roundhouse on TestFlight

- Worth knowing: your to-do, done by Claude
- Why: A 'Coworkers' internal TestFlight group exists for Roundhouse AI. Internal testers must be App Store Connect users on your team; no Apple review needed. Note: push notifications won't work on their own bridge (the push key is yours).
- Link back: to-do #509 (the To-do tab's Catch up)

<!-- decision 2026-12-16 #509 -->

### Fill in Roundhouse AI's TestFlight Test Information (2 min) so your coworker can be invited

- Worth knowing: your to-do, done by Claude
- Why: Apple needs these before any external tester: they're your personal contact details, so you enter them. Then Claude adds the build and your coworker to the 'Coworkers (external)' group and submits for beta review (about a day).
- Link back: to-do #877 (the To-do tab's Catch up)

<!-- decision 2026-12-16 #877 -->

### Run the script that narrows the work-port deny rule

- Worth knowing: your to-do, done by Claude
- Why: You answered 'Yes, narrow it' (#1006/#1151), but only you can edit settings.json. The question closed when you answered, so this row tracks the actual step.
- Link back: to-do #1051 (the To-do tab's Catch up)

<!-- decision 2026-12-16 #1051 -->

## 2026-12-17

### Decisions files: how entries are written (story #247)

- Worth knowing: how the bridge writes into your repos by itself
- Why: Catch up rows can go unread; each repo keeps its own record of them.
- What happened: entries are made through GitHub's API (no checkout), committed by the GitHub noreply address of the
  gh user (never a private address), batched into one PR per repo per day, and merged by the merge queue on green
  checks. A repo whose merges are by hand gets the PR but is never queued. Text the public word check refuses is held
  back, never cut or reworded. Company and work-host names live only in the user's `<state>/private-words.txt`.
- Link back: https://github.com/joshcough/roundhouse/issues/247

### App Store Connect: fill in Roundhouse AI's listing and submit for review

- Worth knowing: your to-do, done by Claude
- Why: Only the account owner can do these clicks; everything to paste is ready in the repo.
- Link back: to-do #638 (the To-do tab's Catch up)

<!-- decision 2026-12-17 #638 -->

### Roundhouse AI: 3 website answers, then Submit (everything else is filled in)

- Worth knowing: your to-do, done by Claude
- Why: Everything else is filled in and checked (listing, screenshots, age rating, price Free, review notes, store build 13). Apple only takes these on the website:
- Link back: to-do #1265 (the To-do tab's Catch up)

<!-- decision 2026-12-17 #1265 -->

## 2026-12-18

### Switch claude-home to the tmux launcher so the Compact button works

- Worth knowing: your to-do, done by Claude
- Why: Compact (PR #72) needs the main Claude inside tmux (installed). Nothing changes until you do this; without it everything works as before, just no Compact button.
- Link back: to-do #530 (the To-do tab's Catch up)

<!-- decision 2026-12-18 #530 -->

### Try the chat scroll on the iPhone

- Worth knowing: your to-do, done by Claude
- Why: Scroll fix (PR #203) installed on the iPhone today.
- Link back: to-do #1033 (the To-do tab's Catch up)

<!-- decision 2026-12-18 #1033 -->

## 2026-12-21

### Tell the owner: One 'osascript ... System Events' call I ran to list app names timed out after 2 minutes (AppleEvent -1712, a sign an Automation prompt may have been waiting). An 'allow Terminal/Claude to 

- Worth knowing: your to-do, done by Claude
- Why: Proof: Nothing is proved yet. What I found: in the Mac app the board is the keyed web board (native=false; MacShell.swift sets only nrNativeShell). So a drop the web view passes to the page goes the same way as in a browser: locateFiles, then POST /v1/board/paths, then paths in the box. The open question is only whether the iOS WKWebView ('Designed for iPad') hands Finder files and folders to the 
- Link back: to-do #1552 (the To-do tab's Catch up)

<!-- decision 2026-12-21 #1552 -->

### Tell the owner: Optional: worker pacing from the plan, by adding one line under ## Limits in ~/.claude-home/coordinator.md (default stays off, fixed 2 workers)

- Worth knowing: your to-do, done by Claude
- Why: Proof: tests/plan-usage.test.mjs 20/20 pass (recorded status line samples for Max and a gateway plus a real rate_limit_event; includes bridge-level GET /v1/status + /v1/tokens tests); tests/pace.test.mjs 8/8; tests/queue-ready.test.mjs 18/18; docs-check, changelog, scrub, token-overhead, coordinator-attention, dev-skills-words, claude-install all pass; board spago test 728/728 (new PlanUsageSpec).
- Link back: to-do #1796 (the To-do tab's Catch up)

<!-- decision 2026-12-21 #1796 -->

### Tell the owner: After the update, look at the usage popover on the work board: it should show dollars of the monthly limit. If it does not, the Plan usage row in Settings > Watchers says why.

- Worth knowing: your to-do, done by Claude
- Why: Proof: No tokens spent: one real pass on the home login took 1.7 s. The only message back was 1 control_response: no assistant message, no result, session cost 0, API time 0 ms, 0 models used. It read the week as 31.4%; the status line's own reading was 31%. Fast tier: 'recorded usage-watcher trying at 7693114c2 (fast tier passed)', 96 test files plus board build and stamp; the full suite was queu
- Link back: to-do #2079 (the To-do tab's Catch up)

<!-- decision 2026-12-21 #2079 -->

## 2026-12-22

### Tell the owner: After the work bridge restarts, switch Plan usage on in Settings > Watchers on the work board on the Mac, then look at the figure at the top.

- Worth knowing: your to-do, done by Claude
- Why: Proof: Fast tier (live.sh --try) passed at ba16959ba: board build, board stamp, 96 test files. Live built with it: live is 31bcf6f9d. Local test files, all passing: watch-plan 10, plan-usage 22, watchers 13, watcher-cards 8, watcher-live 6, watchers-builtin 18, watcher-groups 2, served-contract 19, code-host 7, docs-check 7; board specs 876/876. Browser: a throwaway bridge with Claude off, a fake 
- Link back: to-do #2100 (the To-do tab's Catch up)

<!-- decision 2026-12-22 #2100 -->

### Tell the owner: To-do #2105: allow one restart of com.nrchat.live-merge.home, after the checkout is updated; later updates are then picked up without a manual restart

- Worth knowing: your to-do, done by Claude
- Why: Proof: Fast tier passed at 096275430: 28 test files, recorded 'trying'. live is 1a72e69aa (origin/main + PR #452 + PR #453). Final runs one file at a time, 0 failures: live 29, live-try 19 (includes the live-suite tests), merge-queue 17. Run once before a last small edit to live.mjs, live-reds.mjs and live-suite.mjs, 0 failures: ci-watch 21, live-regen 6, live-catchup 8, live-registry-guard 2, cli
- Link back: to-do #2160 (the To-do tab's Catch up)

<!-- decision 2026-12-22 #2160 -->

## 2026-12-24

### Decide whether to sell in China (James recommends skipping for now)

- Worth knowing: your to-do, done by Claude
- Why: James's 8 Dec email says all 4 apps are blocked in China mainland. Selling there needs an ICP filing number (through a paid agent such as AppInChina), a Security Assessment, and an AI-Generated Content declaration; Apple's deadline for the last two is 31 Jan 2027. James recommends skipping China until the apps earn, then getting a quote from a filing agent. You agreed ('Agreed on skipping China fo
- Link back: to-do #265 (the To-do tab's Catch up)

<!-- decision 2026-12-24 #265 -->

### Tell the owner: Try one test to tell Superwhisper from the board

- Worth knowing: your to-do, done by Claude
- Why: Proof: Could not reproduce in 45 minutes. Setup: headless Brave (board/tools/shots.mjs launch) against throwaway bridges on ports 24611 and 24612, with the board build the owner was served at 9:32 (home-bridge commit b74022ca, which is main + live-dictation #288). files-from-chat #287 was not in that deploy, and pair-polish-sheet #285 and compact-why #290 are on main. Runs, all with 0 lost: real Cmd+V 
- Link back: to-do #1449 (the To-do tab's Catch up)

<!-- decision 2026-12-24 #1449 -->

### Try recording with the microphone in NR Web Dev on the iPad

- Worth knowing: your to-do, done by Claude
- Why: Mic recording in the iPad app is proved only by tests; one real take is the device proof
- Link back: to-do #2274 (the To-do tab's Catch up)

<!-- decision 2026-12-24 #2274 -->

### Press the free usage reset on claude.ai (Dec 25, between 2:30 and 3:59 PM)

- Worth knowing: your to-do, done by Claude
- Why: Claude's holiday gift: a free usage reset that expires Dec 25, 3:59 PM GMT+8; worth most when pressed late, after using lots of usage
- Link back: to-do #2501 (the To-do tab's Catch up)

<!-- decision 2026-12-24 #2501 -->

### Send one screenshot of the Trends page in App Store Connect, set to the last 30 days

- Worth knowing: your to-do, done by Claude
- Why: It shows how many people see each app and how many buy. Without it, any plan for getting the apps noticed is guesswork.
- Link back: to-do #2628 (the To-do tab's Catch up)

<!-- decision 2026-12-24 #2628 -->

### Check that your Apple account is in the small business program (3 minutes)

- Worth knowing: your to-do, done by Claude
- Why: In it, Apple keeps 15% of each sale instead of 30%. It's free to join.
- Link back: to-do #2656 (the To-do tab's Catch up)

<!-- decision 2026-12-24 #2656 -->

### Install the free video tool: paste one line in Terminal

- Worth knowing: your to-do, done by Claude
- Why: I need it to cut and join your how-to videos, starting January 10. It's free.
- Link back: to-do #2664 (the To-do tab's Catch up)

<!-- decision 2026-12-24 #2664 -->
