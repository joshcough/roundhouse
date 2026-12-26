# Send a screenshot to Claude from any screen (story #512)

## Summary

- A camera button on the board's screens: one tap takes the picture and opens a small sheet (picture, where it is from,
  a note, Send). The message lands in Chat with the picture and its place. No Photos, no switching to Chat.
- Phase 1 (half a day, one app install): press the iPhone's screenshot buttons on any panel and the shot is in Chat's tray.
- Then the button and sheet (3 days), browsers, sheets and rows, the share sheet, the other apps: about 9 days here.
- Choice 1: a browser sends the real screen, at the cost of one "allow" click each time. A drawn copy got layouts wrong.
- Choice 2: the button sits at the right end of the tab row (on a phone's Chat tab it stays 📎). The top bar is full.
- Choice 3: one tap takes it, a second sends it. AC5 says "one tap": its words need changing, or say to send at once.
- Choice 4: a system screenshot from other apps comes through a Shortcut he sets up once. Nothing on Apple's site.
- Roundhouse's own icon in the share sheet needs an App ID (and a group) from Apple's site: last phase, parked.
- Not in it: a drawn copy, cropping or marking up, video, Android, Windows, the retired Mac app.

## Since then: it joins a message he is writing (to-do #3266, 2026-12-26)

- Words or a picture in the message box (blanks are no words): the camera's picture goes into Chat's tray, marked with
  where it is from, and Send sends all of it as one message. No sheet; the caret and a running dictation are left alone.
- Chat not in front of him: a line "Added to your message" with Open and Undo. A full message or no picture: said in words.
- Empty box, a message on its way out, or a problem page: the sheet below, as it was.
- The rule is `CaptureHelpers.joins`: the page decides for the app and the browser alike (the app only takes the
  picture). The shared Swift chat has its own draft and the same rule (`AIWindowModel.captureJoins`).

## What is there today

- The app's 📎 menu already has "Screenshot of this screen" (`BoardShell.openAttachMenu`, `ScreenCapture.capture`). But
  📎 lives in the chat's message box, so on a phone the picture is always of Chat. That is the whole complaint.
- A picture travels as: `POST /v1/shot` (raw PNG or JPEG) answers a path on the Mac; the message carries one
  `(screenshot: <path>)` line per picture (`Component/ShotHelpers.purs`, BridgeChat `ShotText`); the watcher prints the
  text as it is, so Claude reads each path. `GET /v1/shots/<name>` serves it back for the bubble.
- Size: the page shrinks a picture first (`Utils/Pictures.js` `BUDGETS`). In a browser on the bridge's own address:
  as it is up to 2 MB and 2752 px. In the app and on a relay profile: at most 1568 px, 1.15 megapixels, 250 KB. The
  relay refuses more than 1 MB (`RPC_UPLOAD_MAX`) and takes a picture in 2400-character pieces; the bridge takes 10 MB
  and 20 pictures a minute from the board.
- The other apps' shared chat (BridgeChat `AIWindow`) has "Screenshot of <app>" in its attach menu too, again only
  inside the chat window.
- The plan the code cites for sending pictures (`2026-12-11-board-send-pictures.md`) is not in this repository; the
  code and its comments are what this plan was read from.

## How a picture of the screen can be taken (tested 2026-12-24)

A throwaway script drove headless Chromium against a dev bridge (`board/tools/dev.mjs`), on the Work tab at 390 by 844
touch (3x), Chat at the same size, and the four-lane board at 1280 by 900 (2x). Each way was compared with the real
screenshot (the share of pixels more than 24 apart on any colour channel).

| way | result | speed | what goes wrong |
| --- | --- | --- | --- |
| Browser screen capture (`getDisplayMedia`, this tab) | the real pixels; 6 to 11% differ, all from scaling (the frame came at 780 by 1688 for a 1170 by 2532 screen until a size is asked for) | 130 to 300 ms after the allow | one browser prompt every time; only on 127.0.0.1 or https (a plain http address on the network has no `mediaDevices`); not in iPhone, iPad or Android browsers; Safari and Firefox let him pick another window, so the sheet must show what was taken |
| Our own drawn copy (the page cloned into an SVG `foreignObject` with the board's CSS, drawn on a canvas) | 14 to 29% differ | 40 to 100 ms | the phone rules (`pointer: coarse`, `hover`) are not applied inside the picture: the top bar drew on three rows, not two, the tab row on two, hover-only Reply marks appeared; a word the real page broke in two ("tomorro / w") was drawn whole, which hides the very bug he would be reporting; scroll places are off; scrollbars appear |
| html2canvas 1.4.1 | none | | throws on `color-mix()`, which board.css uses about 60 times |
| html-to-image 1.11.13 | 42% differ on one screen, threw on the other two | 3.7 s | the board's CSP (`connect-src`, `style-src 'self'`) refuses its fetches and inline styles |
| modern-screenshot 4 | none | | throws reading the stylesheet |
| The app: `ScreenCapture.capture()` (UIKit `drawHierarchy` of the root view) | the real pixels, the native strip under the board included | not measured here (no app builds today); it is what 📎 has used on his devices | native sheets (Allow / Deny, pairing camera) are not in it: they live outside the root view |
| The app: `WKWebView.takeSnapshot` | the real page, without the native strip | async | no gain over the line above |

**Changed on 2026-12-26: a browser's picture is drawn by the page after all.** The drawn copy above failed because the
clone was laid out again from board.css, so the rules about pointer, hover and width were decided again inside the picture.
`board/src/Utils/Draw.js` copies every element on screen with the style the browser already computed for it (and its scroll
place, its fields' words, its ::before and ::after), and breaks each line of words where the screen broke it, so nothing is decided again. Measured the same way in headless Chromium, 11 screens at 4 sizes
and text sizes (`shots.mjs --capture-draw`): at most 1.3% differ, mostly 20 to 90 ms, no question asked. The test also judges the worst block of 32 px, because a word on another line is lost in a whole picture's average. In Safari's engine (Playwright's WebKit, by
hand, 7 settled screens): 0.8 to 2.2%, the same lines and places; the difference is how underlines and edges are smoothed. It works on a phone and on
a plain http address, where the browser's own capture does not exist. That capture stays as the second choice in the sheet
("Use the browser's picture"), for a report about something the page may draw differently. When the browser refuses, or nobody
answers it for two minutes, the drawn picture is back in the sheet. What cannot be drawn (a frame, a
video, a picture that is not loaded) is an empty box, and the sheet says so. A pairing code or a token is covered
(`data-secret`, and every filled password field), and then the browser's own picture is not offered; the app still refuses to take one. The camera hides
while any picture is taken. Choice 1, "No drawn copy" and default 1 below are what was decided before this.

Picked (2026-12-24):

- **iPhone and iPad app: `ScreenCapture.capture()`**, taken at the tap, before anything opens.
- **Browser: `getDisplayMedia` with `preferCurrentTab`**, one frame, then the capture is stopped at once. Where it does
  not exist (a phone's browser, a plain http address), the same button opens the same sheet with "Choose a picture"
  (the system's photo picker) in place of the picture. A picture that is not what he saw is never made.
- **No drawn copy and no capture library.** Fast, but wrong in exactly the places a layout report is about.
- Settled in phase 4 (it does move, and the sheet says so; see "as built" there). Before it: Chrome shows a "sharing this tab" bar while a capture runs, which may make the window a
  little shorter for the frame. Headless shows no bar. Phase 4 checks it in a real Chrome and, if the page moves, says
  so in the sheet.

## The button

- An icon button, a camera in a viewfinder (inline stroke icon, as the gear and search). Secondary look: `panel2`,
  1px `grid`, `radius-md`. The gear's square with a mouse, 44 px under a finger. Label and tooltip: "Send a screenshot
  to Claude". No emoji, no word on the button.
- **Where: the right end of the tab row** (`.tabs`), after the Project menu and the filter box.
- Why not the top bar: at 390 px with Huge text its five controls share one row with 4 px gaps
  (docs/plans/2026-12-22-topbar-fit.md). A sixth does not fit.
- Why not a floating button: it would cover the Reply and "…" buttons at the right of the rows under it.
- By layout (the tab row is built three ways in board.css, so each is its own rule and its own measurement):
  - **A phone, every tab but Chat.** The tab strip already scrolls sideways there
    (`.board:not(:has(> .tabs .tab-chat.on)) > .tabs`), with the Project menu fixed at its right. The button goes after
    the Project menu, fixed too. Cost: 44 px less strip, no new row.
  - **A phone, the Chat tab.** No button in the tab row: that row wraps, and Project plus All / Starred already run out
    of room at 389 px with large text (board.css, the rules after `.tabs:has(.bar-chat-mode)`). Chat's capture stays
    where it is today, in 📎 ("Screenshot of this screen" in the app), beside the box he is about to type in.
  - **An iPad and the web.** `.tabs` scrolls as one row there (`overflow-x: auto`, the strip is `display: contents`), so
    the button is `position: sticky; right: 0` on the row's own background, or the row is restructured: the phase
    measures both and keeps the one that never covers a tab.
- Phase 5 adds the places the tab row does not reach: each full-screen sheet's head row beside its close button
  (Settings, Search, Changes, the wide graph, a watcher's run, Keys), and the page a bridge problem shows in place of
  the lanes.
- **Open popovers are not in a button capture.** The usage popover, the Claude menu and the notices drop from the top
  bar over the tab row's right end (`position: absolute`, z-index 8), and a tap outside closes them. To send one: the
  screenshot buttons in the app (phase 1), or a pasted screenshot in a browser, as today.
- Shown but disabled, with the reason as its tooltip and label, while a capture or its sheet is open.
- Hidden when there is nothing to send to (no bridge set, the pairing page).

## The send sheet

The board's own sheet (HTML, `.sheet`, `radius-lg`, at most 420 px wide), so the app and the browser share it.

- Title: "Send this screen to Claude".
- The picture, small, the whole of it. A tap opens it full screen (the picture viewer).
- "From: Work, Now" (dim). When one row is open: a chip "About: Limiter flag" with a take-off button.
- A note box, "Add a note (optional)". Focused with a mouse; not on a touch screen, so the keyboard does not cover Send.
- Cancel (Secondary) and Send (Primary), 44 px. Escape and a tap outside cancel.
- Send closes the sheet at once and shows a status line: "Sending the screenshot…" with the percent, then "Sent to
  Claude" with "Open Chat". A failure keeps the picture: "Not sent: <why>" with Try again and Discard.
- The status line is its own element, drawn above sheets (they are z-index 60; today's `.toast` is 9, shows one thing
  at a time and is not drawn on a problem page), so a capture sent from Settings still says what happened.
- The message box in Chat and its tray are never touched: a half-typed message stays as it is.
- Taps: one to capture, one to send. AC1 asks for the sheet; AC5 says "in one tap". Two taps do not meet AC5 as it is
  written. Default: ask for AC5 to read "one tap to capture, one to send". The other answer, if he wants it: a second
  way to press (press and hold) that sends at once with a 5-second Undo; half a day, not planned.

### How the send works (what the code needs)

- **The upload.** Today's upload loop (`upLoop`, `setShot`, `inTray`, `ShotSent` in Board.purs) is tied to the tray's
  list. It is made to work on any holder of a picture (the tray's, or the one capture being sent), so retries, the
  percent and "why it failed" are the same code. Not a second loop.
- **The outbox.** `Outgoing` gets a `capture` marker (as `qid` marks an answer), saved and read back in
  `Component/Outbox.purs`. A send the bridge refuses goes to the capture's status line with Try again. Without the
  marker, `flushOutbox` would put the words back in the message box, lines and all.
- **A reload.** From Send until the message is queued (about 140 relay pieces on a slow link) the capture is kept on
  the device and the send starts again after a reload: the prepared JPEG where sent pictures are kept
  (`Utils/PicCache.js`, which today drops the oldest past 300 and gives up a slow read: a waiting capture is never
  dropped and its read waits), the note, the "from" line and the waiting capture's key in Prefs. A phone that drops the page while he switches apps loses nothing. If the device refuses the
  storage, the status line says "Keep Roundhouse open until this is sent".
- **The length.** The note box counts the "(shot from: …)" line and the picture's line against the message limit
  (`maxChars`), as the composer does.
- **A reply to a row** is sent as a plain reply (`answers: false`): a screenshot is never an answer to a question.

## Where it came from

One line in the message, before the picture's line, written by the board (the bridge stores it as text):

```
the +2 chip is cut off
(shot from: To do, Needs you; open: to-do #25; 390 by 844, text Huge)
(screenshot: /…/shots/2026-12-24T10-02-11-123Z.jpg)
```

- One pure function, `shotFrom`, in a new `Component/CaptureHelpers.purs`. At most 200 characters, never a `)` or a
  new line (the line's own end).
- What it says, by place:
  - Chat: "Chat" or "Chat, Starred".
  - Work: "Work, Now" or "Work, Finished".
  - To do: "To do, Needs you" (the sub-tab's own word), plus "graph" in graph mode.
  - PRs or MRs (the tab's own word): the same, plus "graph".
  - Plan, Jira: the tab's word; the open story or epic by its reference.
  - A sheet: "Settings, Tokens", "Search", "Changes of <row>", "Graph of To do", "Watcher run: <name>", "Keys",
    "A picture, full screen".
  - A bridge problem page: its title.
  - Several lanes on screen (iPad, web): each lane's words in screen order, "Work, Now | To do, Needs you | Chat".
  - Then "project <name>" when one is picked; "open: <rows>" for the opened rows on screen (two, then "+3 more");
    the window's size in points; the text size when it is not the default.
- The device is not in the line: the bridge already stores where a message was sent from and Chat shows it by the time.
- Exactly one row open: the message is also sent as a reply to that row (the existing `replyTo`), so the watcher prints
  `[re to-do #25 "…"]` and the bubble quotes the row. The chip's take-off button sends it plain.
- A picture from "Choose a picture" or from the share sheet says "(shot from: a picture he chose)" or "(shot from: the
  share sheet)": the board cannot know what it shows.
- With no note the text is "(screenshot only)", then the line, then the picture's line.
- Every reader of a message's text is taught the line, with one shared pattern beside the screenshot one in each
  language, so nobody sees it raw and nothing counts it as his words:
  - the board: `ShotHelpers` (`shotWords`, the "(screenshot only)" test) and the bubble, which draws it as a caption
    under the picture, "From To do, Needs you";
  - BridgeChat: `ShotText.words` and `display` in `Texts.swift` (used by `Models.swift` and `AIWindow.swift`);
  - the bridge: `replySnippet` and the answer check in `server.mjs`, `replyAsks` and `freeAnswer` in
    `bridge/todos.mjs` (so the line is never part of an answer, and a note ending in "?" still asks back), and
    `sameAsk` in `bridge/repeat.mjs` (so two shots from one place are not called a repeat).
- An older app or bridge shows it as a line of plain words.

## Privacy

- A shot shows whatever is on the screen: chat, to-do and repo names, usage and dollars, an address in Settings.
- Nothing leaves the device without Send. The capture stays in the page's memory; Cancel, Discard or a reload before Send drops
  it. The upload starts at Send, not at the capture. In the app the native side keeps no copy once the page has it.
- The sheet always shows the whole picture before Send. In Safari and Firefox the browser's own picker can hand over
  another window: he sees that before it goes.
- Refused, with the reason in words, while a pairing code or QR is on screen or a token field has text in it: "Not
  while a pairing code is showing".
- After Send the picture is a file in the bridge's `shots` folder on his Mac, as every picture today, and Claude reads
  it by path. No new route, no new place, no new reader.
- The browser's prompt is the browser's; the board never asks for the camera, the microphone or Photos for this.
- The app's page still has no network of its own: the capture comes to it as a message from the app, as 📎's does.

## Over the relay

- No new route and no new limit. The capture goes through `Pictures.prepImage` like any picture: in the app and on a
  relay profile at most 1568 px on its long side, 1.15 megapixels and 250 KB (a JPEG, one rung of the ladder after
  another until it fits); the relay's cap stays 1 MB.
- Measured as JPEG at 0.8 before shrinking: the phone's screen (1170 by 2532) 190 to 230 KB, the desktop board
  (2560 by 1800) 370 KB. A phone's shot becomes about 730 by 1580: 1.9 pixels a point, small text still sharp. An iPad's
  becomes about 930 by 1240, near one pixel a point: 12-point text is just readable. Claude reads a picture at about
  this size anyway, so nothing more would arrive by sending more.
- 250 KB is about 140 relay messages; the status line's percent comes from the `nr-upload` events the tray already uses, and
  a dropped upload is tried again the way a tray picture is.
- The rate cap (20 pictures a minute) and the bridge's sniffing of the bytes are unchanged.

## AC3: a system screenshot straight into Chat

Can it be met without a new app extension? Yes, in two ways that need nothing on Apple's site (phases 1 and 6):

1. **Inside Roundhouse (phase 1, then phase 6).** The app hears that he pressed the screenshot buttons
   (`UIApplication.userDidTakeScreenshotNotification`) and takes its own picture of the same screen. No Photos access;
   his system screenshot is saved as always. Phase 1: the picture goes into Chat's tray and Chat is shown. Phase 6,
   once the sheet exists: a line for 8 seconds instead, "Send that screenshot to Claude", whose tap opens the sheet
   with where it came from. This is also the way to send an open popover, and a native sheet (Allow / Deny) if the
   phase finds that drawing the whole window draws the page on a device; if not, nothing is offered over a native
   sheet.
2. **From anywhere, through the share sheet.** A new App Intent, "Send a picture to Claude" (a picture and an optional
   note), beside "Tell Claude" in `ChatIntents.swift`. It runs in the app's own process: no new target, App ID, group
   or signing change. A Shortcut that takes pictures from the share sheet and calls it puts "Send to Claude" in the
   share sheet of the screenshot editor and of Photos. A second Shortcut, "Take Screenshot" then the intent, on the
   Action button or Back Tap, sends any app's screen in one press. Like "Tell Claude", it refuses on a locked phone.
   - The cost: he builds the two Shortcuts once on each device (about a minute; the steps go in docs/app.md). It shows
     as an action in the share sheet's list, not as Roundhouse's icon in the row of apps.
   - The intent shrinks the picture to the slow budget itself (1568 px, 250 KB): the app's own relay shrink stops at
     400 KB (`BoardRelay.relayPictureMax`), about 220 pieces.
   - Unproved until tried on a device: that the intent gets the picture's bytes from the share sheet, and that a
     250 KB upload through the relay ends inside the time iOS gives a background intent. The phase starts with that
     proof. If the upload runs out of time, the intent keeps the picture and says "Open Roundhouse to finish".

**Roundhouse's own icon in the share sheet** needs a Share Extension: a new target with its own bundle id, so a new
App ID on Apple's site. An extension is another process that cannot read the app's address, token or relay keys, so it
also needs a way to share them: an App Group on both App IDs (what the widget uses; automatic signing cannot assign
it, docs/app.md, "Allow the widget"), or a shared keychain group, which may need no visit to the site but carries the
token only, not the profiles. Default: the widget's group, so one visit serves both. It is the last phase, parked.

## The other apps (AC6)

- Built once in BridgeChat, in SwiftUI (those apps' screens are native, not the board):
  - `CaptureButton(model:)`: the same icon (SF Symbol `camera.viewfinder`), 44 pt, the Night palette written out in the
    file as `ConnectAIView` does.
  - `.captureSheet(model:)`: the same sheet in SwiftUI: picture, "From", note, Cancel, Send, the same words.
  - `ChatHost.captureFrom`, an optional closure: the app's own words for the screen ("Song editor, bar 12"). Default:
    the app's name.
  - It takes the picture with `ScreenCapture.capture()` at the tap and sends with `terminal.send(words, shots:)`
    directly (the way `sendFix` does): always the Terminal chat, Claude on the Mac. Never the Ask chat, the Front Desk
    or its Worker thread, whatever tab the window shows: a report about the screen goes to who can fix it. Default; say
    if another chat should get them.
  - A failed send stays in the sheet with why and Try again. The window's message box is not touched (the window's
    own send puts failed words back in the box; this path does not use it).
  - No button when the app has no bridge (`BridgeConfig.noBridge`, a connected company key only).
  - The words and the `(shot from: …)` line are shared with the board by the parity fixture, so both read and write it
    alike.
- Then each app: re-vendor BridgeChat, put `CaptureButton` in its own top bar, give `captureFrom`. One small change
  an app, in that app's repository, each with its own UI review at its device sizes. The app phase starts by listing
  which apps vendor BridgeChat and which, if any, have a chat of their own web code (those need their own port of the
  sheet and are sized then).

## Phases

Each is one worker and one PR. Every phase with a screen change gets the style guide in its brief and a separate fresh
reviewer who walks it as a new user before merge.

### Phase 1: the screenshot buttons, in the app (half a day). Useful on the iPhone by itself

- He presses the iPhone's or iPad's screenshot buttons on any panel. The app takes its own picture of that screen,
  hands it to the page the way 📎's "Screenshot of this screen" does (`page.attach`), and shows Chat. The shot is in
  the tray; he types and sends. No Photos, no 📎, and the picture is of the panel he was on.
- All of it exists already: `page.attach`, Chat shown by `ShellRouter.shared.send(.chat)`, and the guard of
  `openAttachMenu` (the app in front, no native sheet up). A full tray says so in its own line, in Chat.
- It shows Chat on every screenshot taken inside the app, also one he only wanted in Photos. That is the default
  until phase 6 replaces it with a line he can ignore; the picture in the tray goes nowhere unless he sends it, and
  its take-off button removes it.
- A screenshot of Settings with a pairing code showing lands in the tray like any other: nothing is sent without
  Send. The refusal comes in phase 5, and from then covers this path too.
- No "where it came from" in the message yet, and no new button: those are phase 2.
- As built (2026-12-24), where it differs from the lines above: Chat is not shown by itself. A line says "Screenshot is in
  Chat" for 6 seconds, over no button, and a tap on it goes there. The tile in the tray names the place ("Plan"). A pairing
  code or a typed token on the board is refused already now. A screenshot is uploaded only after Send, not when it lands in
  the tray (he may have wanted it only in Photos).
- Files: `app/App/Sources/BoardShell.swift` (the observer, the guard), `app/App/Tests`, `app/changelog.d/`.
- One app build and install on his iPhone and iPad.

### Phase 2: the button and the sheet, in the board (2.5 days). AC1 and AC2, behind a stand-in

- The button in the tab row (the three layouts above), shown only where `capture` is offered. The sheet, the status
  line, "How the send works" (the upload loop, the outbox marker, the kept copy), `shotFrom` for the six panels,
  several lanes, the project and the size, and every reader of the new line.
- Built and reviewed in headless Chromium against a stand-in for the app's half (as hands-free's
  `nrNativeStandIn`): the page asks `{v: 1, op: "capture"}` and the stand-in answers the `nr-native` event
  `{kind: "capture", picture}`. Nothing changes for him until phase 3.
- Files: `Capture.purs` and `CaptureHelpers.purs` (new, in `board/src/Component/`), `Board.purs`, `Action.purs`,
  `Outbox.purs`, `ShotHelpers.purs`, `ChatPanel.purs` (the caption), `board/src/Bridge/Native.js` and its PureScript
  side, `board/src/Utils/PicCache.js`, `board/static/board.css`, `board/tools/shots.mjs` (`--capture`),
  `swift/Sources/BridgeChat/Texts.swift`, `bridge/server.mjs`, `bridge/todos.mjs`, `bridge/repeat.mjs`,
  `tests/fixtures/parity/shots.json`, `changelog.d/`.

### Phase 3: the app answers the button (half a day). AC5

- `BoardNative` parses `capture` and offers it in `nrNativeFeatures`; `BoardShell` takes the picture
  (`ScreenCapture.capture()`, guarded as 📎's menu is) and answers with the event.
- Files: `app/App/Sources/BoardNative.swift`, `BoardShell.swift`, `app/App/Tests`, `app/changelog.d/`.
- One app build and install. He sends one from Work on his iPhone: AC5 (see the two taps, above).

- Phases 2 and 3 as built (2026-12-25), where they differ from or add to the lines above: a browser, and an app that does
  not offer `capture`, has no button until phase 4. When the app takes no picture (something of its own covers the board)
  or does not answer in 5 seconds, a line says so and no sheet opens. The status line says "Screenshot not sent yet, but
  kept: <why>", with Try now filled and Discard at the other end; it takes the lowest place that covers no button
  (`Utils/Quiet.js`) and keeps it from "Sending" to "Sent". One capture at a time: the button is off, with the reason in
  its title, while a sheet is open or an upload is going. The bridge's copy of the new line's pattern is
  `bridge/shot-lines.mjs`.

### Phase 4: browsers (1 day)

- `getDisplayMedia` behind the same button; the size asked for; the first frame, then stop. "Choose a picture" where
  it does not exist. The refusals in words: he said no to the prompt, the browser has none.
- The real-Chrome check of the "sharing this tab" bar, and Safari's picker, written into the PR with pictures.
- Files: `Capture.js` (new, in `board/src/Utils/`) and its PureScript side, `Capture.purs`, `Board.purs`, `board.css`,
  `board/tools/shots.mjs` (the launch takes extra flags), `docs/setup.md` or `docs/app.md` (one paragraph).

### Phase 5: sheets, the problem page and rows (1 day)

- The button in the six sheets' head rows and on the problem page.
- `shotFrom` for sheets and opened rows; the "About" chip and the reply.
- The pairing-code and token-field refusal (it comes with the Settings button: before this phase the button cannot
  see Settings). It covers the screenshot buttons' path too: the page drops such a picture and says why.
- Files: `Settings.purs`, `Search.purs`, `DiffPanel.purs`, `WatcherCard.purs`, `Board.purs` (graph, keys and problem
  pages), `Capture.purs`, `CaptureHelpers.purs`, `board.css`, `board/tools/shots.mjs`.

- Phases 4 and 5 as built (2026-12-25), where they differ from or add to the lines above:
  - Chrome's sharing bar does move the page: 57 px in a headless browser with the prompt accepted, sliding in before the
    first frame. The sheet says "The browser's sharing bar made the page a little shorter in this picture." and the page
    is as it was once the frame is taken. What a real Chrome window and Safari show is still to be looked at by eye.
  - The browser's picker can give another window. Only a capture that proves it is this page (its capture handle, or this
    tab's kind and size) is called "this screen"; any other is shown as "a window you picked in the browser", and the
    message's line says so. A chosen picture is "a chosen picture; the board showed ...".
  - After a "no" the sheet offers "Ask the browser again" beside "Choose a picture"; the note and the row are kept.
  - A row counts as open when it is in the picture, not when it has been scrolled away. With two or more open, the line
    names them and the message is a plain one.
  - From 800 px on the button says "Screenshot" beside its icon (UI review: a new user looked for it on the row first), on
    the tab row, Settings, Changes, the graph and the problem page. Narrower, and in Search, Keys and a watcher's run, it
    is the icon.
  - Keys has its button at the foot, where its Close is. The old Mac window has no button. The picture viewer and the
    update sheet have none.
  - On a problem page the screenshot is kept, and goes by itself when the board works again.
  - The status line no longer looks for a free place: it lies at the foot of the page, and the page or the sheet over it
    ends where it begins (`dockLine`, `Utils/Quiet.js`). So it covers nothing at any text size and stays in one place.

### Phase 6: the share sheet, no extension (1.5 days). AC3

- As built (2026-12-26), another way than the intent: the app says it opens pictures (`CFBundleDocumentTypes`, public.image,
  rank Alternate), so the system offers Roundhouse in the share sheet and hands the app a copy; `ShellRouter.picture` reads it, removes the
  copy and puts it in Chat's tray. No extension, entitlement, app group or Shortcut. The intent below is not built. A phone's Chat tab has the camera too now: its tabs are one strip that
  scrolls, and Project, All / Starred and the camera share the row under it.

- First the device proof of the intent (above). Then the intent with its own shrink, the steps for the two Shortcuts
  in docs/app.md, and phase 1's buttons now opening the sheet's line instead of the tray.
- Files: `app/App/Sources/ChatIntents.swift`, `BoardShell.swift`, `BoardNative.swift`,
  `swift/Sources/BridgeChat/ScreenCapture.swift` (the whole-window way), `ImagePrep.swift` (the slow budget),
  `Board.purs` and `Capture.purs` (the line), `app/App/Tests`, `docs/app.md`.
- Ends with an install, and a to-do for him: make the two Shortcuts.

### Phase 7: the shared package (1.5 days). AC6, the part built once

- `CaptureButton`, `.captureSheet`, `ChatHost.captureFrom`, the send. Roundhouse's own app does not use them (its
  screens are the board).
- Files: in `swift/Sources/BridgeChat/`, `CaptureToChat.swift` (new), `AIWindowModel.swift`, `Models.swift`,
  `Texts.swift`, `BridgeChatID.swift`, `StubBridge.swift`; in `swift/Tests/BridgeChatTests/`, `CaptureTests.swift` (new).

- As built (2026-12-26), where it differs from or adds to the lines above:
  - The views are in `CaptureView.swift`. An app whose bar has its own buttons passes their style; `says:` adds the word
    "Screenshot" where there is room; `.captureSheet(model:openChat:)` offers "Open chat" after a send when the app can.
  - The picture is of the whole window (`ScreenCapture.window()`), an open sheet included, so a button in a sheet sends
    that sheet.
  - A filled password field, and what a view marks with `captureSecret()` (the pairing code), is painted over and the sheet
    says so; nothing is refused.
  - The button is there once the server at the address has said it takes messages for Claude, and stays while that Mac is
    asleep. No address, a company's key alone or a model server on the network: no button.
  - The sheet stays until the message is there: "Sending", then "Sent to Claude" for 4 seconds, or "Not sent: <why>" with Try
    again. A picture that already reached the Mac is not uploaded twice. Cancel works until the message itself is on its way.
  - The line gives the text size by iOS's own steps ("text XXL").

### Phase 8: each app (about half a day an app). AC6, the rest

- In each app's own repository: re-vendor, place the button, `captureFrom`, UI review at its sizes, install.
  iPhone apps are reviewed at phone size too.

### Phase 9, parked: Roundhouse in the share sheet's row of apps (1.5 days after Apple's site)

- Starts only when the App ID (and the group) exist. A `RoundhouseShare` target in `app/App/project.yml`, left out
  of the build until Apple allows it, the way `build-ipad.sh` leaves the widget out (`app/tools/widget-signing.mjs`).
- Files: `app/App/project.yml`, a new `Share` folder in `app/App/`, `app/tools/build-ipad.sh`, `widget-signing.mjs`,
  `docs/app.md`.

Days: phases 1 to 7 are 9 days in this repository (0.5, 2.5, 0.5, 1, 1, 1.5, 1.5 and half a day of review fixes
spread over them); phase 8 about half a day an app; phase 9 a day and a half once Apple's site is done.

## Tests

- Board specs (`board/test/Test/CaptureSpec.purs`, new): `shotFrom` for every place above, its length cap and the
  characters it never lets through; the message's text with and without a note and a row; the bubble's caption; the
  refusal rule. `ShotsSpec.purs` and `ShotsTests.swift`: the parity fixture's new cases, read by both, the note-less
  message among them ("(screenshot only)", the line, the picture). `OutboxSpec`: the capture marker saved and read
  back; a refused capture never reaches the message box.
- `NativeSpec.js`: the `capture` message and its event; an app that does not offer it shows no button.
- Bridge tests: `replySnippet` drops the new line; a reply with the line is no answer to a question and a note ending
  in "?" still asks back (`replyAsks`, `freeAnswer`); two note-less shots from one place are no repeat (`sameAsk`).
- A reload between Send and the queue (the `--capture` run cuts the upload, reloads, and the message still arrives
  once).
- `board/tools/shots.mjs --capture <out>` on a dev bridge, headless Chromium, 390 and 320 touch, 1194 and 1280, Default
  and Huge: the button is 44 px under a finger and inside the tab row; the tab row and the top bar keep their rows
  (`--topbar`, `--tidy` and `--worktab` baselines unchanged); the sheet's Send is on screen at 320 with the keyboard
  down; a capture then Send puts one message with one picture and the right "From" in the thread; Cancel sends
  nothing and uploads nothing (the bridge's `shots` folder stays empty).
- Phase 4: the same run with `--auto-accept-this-tab-capture`: the captured frame matches the real screenshot (under
  2% of pixels apart once the size is asked for); with `mediaDevices` taken away the sheet offers "Choose a picture".
- App unit tests (`app/tools/unittest.sh`, StubBridge): the screenshot observer attaches one picture and only while the
  app is in front with no native sheet; `BoardNative` parses `capture`; the event's script; the intent sends one
  picture and its note at the slow budget, refuses when locked, and keeps the picture when the upload times out.
- Swift package (`cd swift && swift test`): `CaptureTests` against StubBridge: one upload, one message, the line.
- The relay: `tests/app-relay.test.mjs` already covers a picture in pieces; one case with a capture-sized JPEG.
- Before each commit `node tools/built-files.mjs --restore`; the whole suite as CLAUDE.md says.

## Defaults taken (say if any is wrong)

1. The real screen with one browser prompt, over a drawn copy with none.
2. The tab row's right end, not the top bar, not a floating button; a phone's Chat tab keeps 📎.
3. One tap to capture, one to send; AC5's words change to match. No send-at-once.
4. The origin as a line of text in the message, not a new field on the bridge.
5. One open row makes the message a reply to that row.
6. Other apps send captures to the Terminal chat (Claude on the Mac), never the Ask chat or the Front Desk.
7. AC3 is met by the Shortcut in the share sheet; the app-row icon waits for Apple's site.
8. An open popover is not in a button capture; the screenshot buttons take it.
9. A capture being sent survives a reload (kept on the device until it is queued).

## Not in it

- A drawn copy of the page, or any capture library.
- Cropping, arrows, blurring part of a picture.
- More than the screen: a whole scrolled list in one picture.
- Video or a screen recording.
- A keyboard key for it on the web (easy to add once the button is used).
- The Mac app (retired), Android, Windows.
